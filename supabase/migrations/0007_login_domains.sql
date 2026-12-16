-- Personal accounts (Admin, Manager, HRBP, TA Lead, TA, Finance/Audit) log in with a company email.
-- Shared PIN accounts (stores, Marketing) keep short usernames. Admin can add domains in Cài đặt ▸ login_domains.
insert into public.settings (key, value) values ('login_domains', '["acfc.com.vn"]') on conflict (key) do nothing;
