-- Only restore into a matching profile. Inserts are all-or-nothing and never
-- overwrite a newer version. Keep legacy reads compatible while rollout is gated.
alter table public.transactions
  add column if not exists rate_idr_per_twd text,
  add column if not exists destination_amount numeric,
  add column if not exists cash_receipt jsonb,
  add column if not exists adjustment_delta numeric,
  add column if not exists count_id uuid,
  add column if not exists count_snapshot jsonb;

create function public.restore_wallet_profile(p_owner uuid, p_backup jsonb)
returns integer language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
  table_name text;
  item jsonb;
  source jsonb;
  existing jsonb;
  normalized jsonb;
  columns text;
  total integer := 0;
  guest boolean := p_backup->>'owner'='guest';
begin
  if auth.uid() is null or auth.uid() is distinct from p_owner or p_backup->>'app' is distinct from 'FinPath'
    or (p_backup->>'version') is distinct from '2'
    or (not coalesce(guest,false) and p_backup->>'owner' is distinct from p_owner::text)
    then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_owner::text,0));
  foreach table_name in array array['app_settings','wallets','budget_categories','budget_rules','recurring_rules',
    'investment_config','estimation_plans','goals','holdings','dividend_logs','net_worth_snapshots','transactions'] loop
    source := p_backup->table_name;
    if guest then
      if table_name='app_settings' then source := jsonb_build_array((p_backup->'settings') || jsonb_build_object('id',p_owner)); end if;
      if table_name='investment_config' then source := case when jsonb_typeof(source)='object' then jsonb_build_array(source) else '[]' end; end if;
      if table_name='dividend_logs' then source := p_backup->'dividends'; end if;
    end if;
    if source is null then continue; end if;
    if jsonb_typeof(source)<>'array' then raise check_violation; end if;
    if table_name='wallets' then
      if exists(select 1 from jsonb_array_elements(source) w where w->>'default_change_wallet_id' is not null
        and not exists(select from jsonb_array_elements(source) c where c->>'id'=w->>'default_change_wallet_id'
          and c->>'cash_role'='coins' and c->>'currency'=w->>'currency' and c->>'type'='cash')) then raise check_violation; end if;
      -- Insert pouches before their referencing notes wallets.
      select jsonb_agg(w order by (w->>'default_change_wallet_id' is not null)) into source from jsonb_array_elements(source) w;
    end if;
    for item in select value from jsonb_array_elements(source) loop
      if item->>'id' is null or (item->>'user_id' is not null and (item->>'user_id')::uuid<>p_owner)
        then raise check_violation; end if;
      item := item || jsonb_build_object('user_id',p_owner);
      if table_name in ('transactions','recurring_rules') and exists(
        select from (select item->>'wallet_id' as id union all select item->>'transfer_wallet_id'
        union all select value->>'wallet_id' from jsonb_array_elements(nullif(item->'wallet_splits','null'))) refs
        where id is not null and not exists(select from public.wallets w where w.id=refs.id::uuid and w.user_id=p_owner)
      ) then raise check_violation; end if;
      if table_name='transactions' and item->>'recurring_rule_id' is not null and not exists(
        select from public.recurring_rules r where r.id=(item->>'recurring_rule_id')::uuid and r.user_id=p_owner)
        then raise check_violation; end if;
      if table_name='dividend_logs' and item->>'holding_id' is not null and not exists(
        select from public.holdings h where h.id=(item->>'holding_id')::uuid and h.user_id=p_owner)
        then raise check_violation; end if;
      execute format('select to_jsonb(t) from public.%I t where id=$1 and user_id=$2',table_name)
        into existing using (item->>'id')::uuid,p_owner;
      if existing is not null then
        execute format('select to_jsonb(r) from jsonb_populate_record(null::public.%I,$1) r',table_name)
          into normalized using item;
        if not exists(select from jsonb_object_keys(item) k where normalized->k is distinct from existing->k)
          then continue; end if;
        raise serialization_failure;
      end if;
      -- Column names are selected from the catalog for the fixed allowlist above.
      select string_agg(quote_ident(a.attname),',' order by a.attnum) into columns
        from pg_attribute a where a.attrelid=format('public.%I',table_name)::regclass
          and a.attnum>0 and not a.attisdropped and item ? a.attname::text;
      execute format('insert into public.%1$I(%2$s) select %2$s from jsonb_populate_record(null::public.%1$I,$1)',table_name,columns)
        using item;
      total := total+1;
    end loop;
  end loop;
  return total;
end $$;
revoke all on function public.restore_wallet_profile(uuid,jsonb) from public,anon;
grant execute on function public.restore_wallet_profile(uuid,jsonb) to authenticated;
