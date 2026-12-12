-- TÀI CHÍNH v6.3: TK chi tiêu tách riêng từng chi nhánh (số dư đầu kỳ của quỹ nằm theo chi nhánh). Chạy MỘT lần trên Supabase SQL Editor, sau 01, 02, 03 và TRƯỚC khi đưa code v6.3 lên.
alter table tc_opening add column if not exists fund bigint not null default 0;
alter table tc_opening_log add column if not exists old_fund bigint;
alter table tc_opening_log add column if not exists new_fund bigint not null default 0;
