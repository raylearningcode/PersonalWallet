-- Additive shadow ledger. Do not enable client writes until legacy writers are retired.
alter table public.wallets add column if not exists group_name text,
  add column if not exists archived boolean not null default false;

create table public.wallet_operations (
  user_id uuid not null references auth.users on delete cascade,
  operation_id uuid not null,
  event_id uuid not null,
  revision integer not null check (revision > 0),
  cursor_id bigint generated always as identity,
  records jsonb not null check (jsonb_typeof(records) = 'array'),
  created_at timestamptz not null default now(),
  primary key (user_id,operation_id),
  unique(user_id,event_id,revision),
  unique(user_id,cursor_id)
);
create table public.wallet_postings (
  user_id uuid not null,
  operation_id uuid not null,
  row_id uuid not null,
  wallet_id uuid not null references public.wallets(id),
  currency text not null,
  delta numeric not null check (delta <> 0),
  role text not null,
  primary key(user_id,operation_id,row_id,wallet_id),
  foreign key(user_id,operation_id) references public.wallet_operations on delete cascade
);
alter table public.wallet_operations enable row level security;
alter table public.wallet_postings enable row level security;
revoke all on public.wallet_operations,public.wallet_postings from public,anon,authenticated;
grant select on public.wallet_operations,public.wallet_postings to authenticated;
create policy own_operations on public.wallet_operations for select to authenticated using (user_id=auth.uid());
create policy own_postings on public.wallet_postings for select to authenticated using (user_id=auth.uid());

-- Only this function can append a receipt or a posting. An empty revision is a tombstone.
create function public.commit_wallet_group(p_operation uuid,p_event uuid,p_base integer,p_records jsonb)
returns bigint language plpgsql security definer set search_path = pg_catalog,public as $$
declare
  owner_id uuid := auth.uid();
  receipt public.wallet_operations%rowtype;
  entry jsonb;
  leg jsonb;
  src uuid;
  dest uuid;
  units numeric;
  code text;
  rev integer;
  row_key uuid;
  pos integer := 0;
  kind text;
  rate numeric;
begin
  if owner_id is null then raise insufficient_privilege; end if;
  -- Serialize per owner before assigning the feed cursor, including concurrent retries.
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text,0));
  select * into receipt from public.wallet_operations where user_id=owner_id and operation_id=p_operation;
  if found then
    if receipt.event_id is distinct from p_event or receipt.records is distinct from p_records
       or receipt.revision is distinct from p_base+1 then raise unique_violation; end if;
    return receipt.cursor_id;
  end if;
  select coalesce(max(revision),0) into rev from public.wallet_operations where user_id=owner_id and event_id=p_event;
  if p_base is distinct from rev then raise serialization_failure; end if;
  if jsonb_typeof(p_records) is distinct from 'array' or jsonb_array_length(p_records)>3
    or (rev=0 and jsonb_array_length(p_records)=0 and not exists(
      select from public.transactions where id=p_event and user_id=owner_id)) then raise check_violation; end if;
  insert into public.wallet_operations(user_id,operation_id,event_id,revision,records)
    values(owner_id,p_operation,p_event,rev+1,p_records) returning * into receipt;
  for entry in select value from jsonb_array_elements(p_records) loop
    pos := pos+1;
    src := (entry->>'wallet_id')::uuid;
    dest := (entry->>'transfer_wallet_id')::uuid;
    row_key := (entry->>'id')::uuid;
    units := (entry->>'original_amount')::numeric;
    code := entry->>'original_currency';
    kind := entry->>'type';
    rate := (entry->>'rate_idr_per_twd')::numeric;
    if (entry->>'user_id' is not null and (entry->>'user_id')::uuid<>owner_id)
      or row_key is null or (pos=1 and (row_key<>p_event or coalesce((entry->>'is_system_generated')::boolean,false)))
      or (pos>1 and (row_key=p_event or (entry->>'linked_transaction_id')::uuid is distinct from p_event
        or (entry->>'is_system_generated')::boolean is not true or kind not in ('expense','transfer')))
      or kind is null or kind not in ('income','expense','transfer','recurring')
      or (entry->>'date')::date is null or jsonb_typeof(entry->'amount') is distinct from 'number'
      or jsonb_typeof(entry->'original_amount') is distinct from 'number'
      or units<=0 or (entry->>'amount')::numeric<=0 or entry->>'adjustment_delta' is not null
      or (code='IDR' and (units<>trunc(units) or (kind<>'transfer' and (rate is null or rate<=0
        or round(units/rate,2)<>(entry->>'amount')::numeric))))
      or (code='TWD' and units<>(entry->>'amount')::numeric)
      or code is null or code not in ('IDR','TWD') then raise check_violation; end if;
    if jsonb_typeof(entry->'split_portions')='array' and (select sum((value->>'amount')::numeric)
      from jsonb_array_elements(entry->'split_portions')) is distinct from (entry->>'amount')::numeric then raise check_violation; end if;
    if jsonb_typeof(entry->'wallet_splits')='array' then
      if kind<>'expense' or src is not null or (select sum(coalesce(value->>'original_amount',value->>'amount')::numeric)
        from jsonb_array_elements(entry->'wallet_splits')) is distinct from units then raise check_violation; end if;
    end if;
    for leg in select value from jsonb_array_elements(coalesce(nullif(entry->'wallet_splits','null'),jsonb_build_array(entry))) loop
      src := (leg->>'wallet_id')::uuid;
      units := coalesce(leg->>'original_amount',leg->>'amount')::numeric;
      if units is null or units<=0 or not exists(select from public.wallets where id=src and user_id=owner_id
        and currency=code and not archived) then raise check_violation; end if;
      insert into public.wallet_postings values(owner_id,p_operation,row_key,src,code,
        case when kind='income' then units else -units end,case when pos>1 and kind='expense' then 'fee' else kind end);
    end loop;
    if kind='transfer' then
      select currency into code from public.wallets where id=dest and user_id=owner_id and not archived;
      if not found or dest=src or code not in ('TWD','IDR') then raise check_violation; end if;
      if code<>entry->>'original_currency' then units := (entry->>'destination_amount')::numeric; end if;
      if units is null or units<=0 or (code='IDR' and units<>trunc(units)) then raise check_violation; end if;
      insert into public.wallet_postings values(owner_id,p_operation,row_key,dest,code,units,'destination');
    elsif dest is not null then raise check_violation; end if;
  end loop;
  return receipt.cursor_id;
end $$;
revoke all on function public.commit_wallet_group(uuid,uuid,integer,jsonb) from public,anon;
grant execute on function public.commit_wallet_group(uuid,uuid,integer,jsonb) to authenticated;
