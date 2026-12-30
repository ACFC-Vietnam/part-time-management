-- Support address on the sign-in page (Admin ▸ Cài đặt can change it later). Only replaces the original value. Safe to re-run.
update public.settings set value = '"luan.lephuocthanh@acfc.com.vn"'::jsonb
 where key = 'hr_contact' and value = '"HR Communication · hrcommunication@acfc.com.vn"'::jsonb;
