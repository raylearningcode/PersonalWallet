-- Disposable database only. Simulate two authenticated principals.
begin;
insert into auth.users (id) values ('10000000-0000-0000-0000-000000000001'), ('10000000-0000-0000-0000-000000000002');
insert into wallets(id,user_id,name,currency) values
('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','A','TWD'),
('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002','B','TWD');
set local role authenticated;
set local test.owner='10000000-0000-0000-0000-000000000001';
do $$
declare
  op uuid := gen_random_uuid();
  event uuid := gen_random_uuid();
  row_a jsonb := jsonb_build_object('id',event,'wallet_id','20000000-0000-0000-0000-000000000001',
    'amount',85,'original_amount',85,'original_currency','TWD','type','expense','category','Food','description','Lunch','date','2026-12-22');
  payload jsonb := jsonb_build_array(row_a);
  receipt bigint;
begin
  receipt := commit_wallet_group(op,event,0,payload);
  if receipt <> commit_wallet_group(op,event,0,payload) then raise exception 'duplicate'; end if;
  begin
    perform commit_wallet_group(op,event,0,'[]');
    raise exception 'mismatched replay accepted';
  exception when unique_violation then null; end;
  begin
    perform commit_wallet_group(gen_random_uuid(),event,0,payload);
    raise exception 'stale edit accepted';
  exception when serialization_failure then null; end;
  begin
    perform commit_wallet_group(gen_random_uuid(),event,1,payload || jsonb_build_array(row_a || jsonb_build_object(
      'id',gen_random_uuid(),'is_system_generated',true,'linked_transaction_id',event,'wallet_id','20000000-0000-0000-0000-000000000002')));
    raise exception 'foreign wallet accepted';
  exception when check_violation then null; end;
  if (select count(*) from wallet_operations) <> 1 or (select count(*) from wallet_postings) <> 1 then
    raise exception 'rollback failed';
  end if;
  perform commit_wallet_group(gen_random_uuid(),event,1,'[]');
  if (select count(*) from wallet_operations) <> 2 then raise exception 'missing tombstone'; end if;
end $$;
set local test.owner='10000000-0000-0000-0000-000000000002';
do $$ begin
  if exists(select from wallet_operations) or exists(select from wallet_postings) then raise exception 'owner isolation failed'; end if;
end $$;
set local test.owner='10000000-0000-0000-0000-000000000001';
reset role;
grant select, insert, update on public.recurring_rules to authenticated;
set local role authenticated;
do $$
declare r uuid := gen_random_uuid();
begin
  insert into public.recurring_rules(id,user_id,description,amount,original_amount,original_currency,type,category,wallet_id,next_due_date)
    values(r,auth.uid(),'Rent',500,500,'TWD','expense','Rent','20000000-0000-0000-0000-000000000001','2026-12-01');
  if not post_wallet_occurrence(r,'2026-12-01','2027-01-01',true,null) then raise exception 'missing occurrence'; end if;
  if post_wallet_occurrence(r,'2026-12-01','2027-01-01',true,null) then raise exception 'duplicate occurrence'; end if;
  if (select installment_paid from recurring_rules where id=r)<>1 then raise exception 'double advancement'; end if;
end $$;
reset role;
grant select,insert on public.wallets,public.transactions to authenticated;
set local role authenticated;
do $$
declare
  wallet uuid := gen_random_uuid();
  backup jsonb := jsonb_build_object('app','FinPath','owner',auth.uid(),'version',2,
    'wallets',jsonb_build_array(jsonb_build_object('name','Recovery','balance',10,'id',wallet,'created_at','2026-12-01T00:00:00.000Z')));
begin
  begin
    perform public.restore_wallet_profile(auth.uid(),backup || jsonb_build_object('transactions',
      jsonb_build_array(jsonb_build_object('id',gen_random_uuid(),'wallet_id','20000000-0000-0000-0000-000000000002'))));
    raise exception 'foreign import accepted';
  exception when check_violation then null; end;
  if exists(select from public.wallets where id=wallet) then raise exception 'partial import'; end if;
  if public.restore_wallet_profile(auth.uid(),backup)<>1 then raise exception 'restore failed'; end if;
  if public.restore_wallet_profile(auth.uid(),backup)<>0 then raise exception 'non-idempotent restore'; end if;
end $$;
rollback;
