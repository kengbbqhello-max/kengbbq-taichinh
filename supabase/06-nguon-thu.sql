-- Nhiều nguồn thu trong một ngày. Chạy NGAY TRƯỚC khi deploy code mới (code cũ còn ghi đè theo (branch_id, date)).
alter table tc_revenue add column if not exists source text not null default 'Bán hàng';
alter table tc_revenue drop constraint if exists tc_revenue_branch_id_date_key;
create unique index if not exists ux_tc_rev_src on tc_revenue (branch_id, date, source);
