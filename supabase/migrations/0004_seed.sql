-- Default settings and reasons (editable in Admin ▸ Cài đặt)
insert into public.settings (key, value) values
  ('max_headcount', '10'), ('max_audit_stores', '30'), ('urgent_days', '2'), ('horizon_days', '180'),
  ('quick_shifts', '["08:00-22:00","09:00-17:00","12:00-20:00","14:00-22:00","08:30-16:30","16:00-22:00"]'),
  ('positions', '{"store":"Part-time Sales Staff","audit":"Audit Staff","marketing":"Event Staff"}'),
  ('depts', '[["Marketing – Nhóm 1","MKT1","dept-mkt-1",[]],["Marketing – Nhóm 2","MKT2","dept-mkt-2",[]]]'),
  ('hr_contact', '"HR Communication · hrcommunication@acfc.com.vn"'),
  ('sync_url', '""')
on conflict (key) do nothing;

insert into public.reasons (label, scope, note_required, sort) values
  ('Thiếu nhân sự (nghỉ phép, nghỉ việc)', 'store', false, 10),
  ('Cao điểm bán hàng (Sale, Lễ, Tết)', 'store', false, 20),
  ('Sự kiện / Khai trương / Trưng bày', 'store', false, 30),
  ('Kiểm kê / Kiểm kho', 'store', false, 40),
  ('Kiểm kê định kỳ', 'audit', false, 50),
  ('Kiểm kê đột xuất', 'audit', true, 60),
  ('Sự kiện / Activation / Booth', 'marketing', false, 70),
  ('Hỗ trợ dự án Marketing', 'marketing', false, 80),
  ('Sale Project (sự kiện bán hàng)', 'sale_project', false, 90),
  ('Khác', 'all', true, 999);
