-- TÀI CHÍNH v5.2: vai trò Kế Toán (bảng phân quyền chi nhánh) và Kho Tổng như một chi nhánh. Chạy MỘT lần trên Supabase SQL Editor.
create table if not exists tc_grants (user_id integer not null, branch_id integer not null, primary key (user_id, branch_id));
alter table public.tc_grants enable row level security;
do $$ begin if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on public.tc_grants from anon, authenticated; end if; end $$;
insert into tc_branches (id, name, address) values (9001, 'Kho Tổng', 'Kho trung tâm của chuỗi') on conflict (id) do nothing;
