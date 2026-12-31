-- A single locked rule advances with its occurrence. No client-side upsert race.
create function public.post_wallet_occurrence(
  p_rule uuid, p_due date, p_next date, p_active boolean, p_rate numeric
) returns boolean language plpgsql security invoker set search_path = pg_catalog,public as $$
declare
  r public.recurring_rules%rowtype;
  owner_id uuid := auth.uid();
  event uuid := gen_random_uuid();
  base_amount numeric;
  row_data jsonb;
begin
  select * into strict r from public.recurring_rules
    where id=p_rule and user_id=owner_id for update;
  if not r.active or r.next_due_date <> p_due then
    if exists(select from public.wallet_operations where user_id=owner_id
        and records->0->>'recurring_rule_id'=p_rule::text and records->0->>'recurring_due_date'=p_due::text
        and (records->0->>'rate_idr_per_twd')::numeric is distinct from p_rate) then raise serialization_failure; end if;
    return false;
  end if;
  if p_next is null or p_next<=p_due or p_due>r.end_date or r.installment_paid>=r.installment_total then
    raise check_violation;
  end if;
  if r.original_currency='IDR' and (p_rate is null or p_rate<=0) then raise check_violation; end if;
  base_amount := case when r.original_currency='IDR' then round(r.original_amount/p_rate,2) else r.original_amount end;
  row_data := jsonb_build_object('id',event,'user_id',owner_id,'type',r.type,'wallet_id',r.wallet_id,
    'transfer_wallet_id',r.transfer_wallet_id,'recurring_rule_id',r.id,'recurring_due_date',p_due,
    'category',r.category,'description',r.description,'date',p_due,'needs_review',false,
    'original_amount',r.original_amount,'original_currency',r.original_currency,'amount',base_amount,
    'rate_idr_per_twd',p_rate::text,'created_at',now(),'revision',1);
  perform public.commit_wallet_group(gen_random_uuid(),event,0,jsonb_build_array(row_data));
  update public.recurring_rules set next_due_date=p_next,installment_paid=installment_paid+1,active=p_active
    where id=p_rule and user_id=owner_id;
  return true;
end $$;
revoke all on function public.post_wallet_occurrence(uuid,date,date,boolean,numeric) from public,anon;
grant execute on function public.post_wallet_occurrence(uuid,date,date,boolean,numeric) to authenticated;
