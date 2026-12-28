-- Synthetic fixture only, shared by local PostgreSQL tests.
insert into auth.users(id)values('11111111-1111-4111-8111-111111111111');
insert into public.admin_profiles(user_id,role)values('11111111-1111-4111-8111-111111111111','owner');
insert into public.calendar_sources(provider,name,enabled,import_url)values('airbnb','Synthetic Airbnb',true,'https://fixture.invalid/airbnb'),('booking','Synthetic Booking',true,'https://fixture.invalid/booking')
on conflict(provider)do update set enabled=true,import_url=excluded.import_url;
insert into public.reservations(reference,check_in,check_out,nights,guest_first_name,guest_last_name,guest_email,guest_phone,guest_count,subtotal,extras_total,taxes,total,currency,payment_status,status,source,provider,ical_uid)
values('LONG-FIXTURE','2026-12-21','2027-09-17',270,'Fixture','Only','fixture@example.test','0000000000',2,0,0,0,0,'eur','paid','confirmed','booking','booking','long-fixture'),
('AIRBNB-JAN','2027-01-23','2027-01-24',1,'Fixture','Only','fixture@example.test','0000000000',2,0,0,0,0,'eur','paid','confirmed','airbnb','airbnb','jan-fixture'),
('AIRBNB-FEB','2027-02-13','2027-02-14',1,'Fixture','Only','fixture@example.test','0000000000',2,0,0,0,0,'eur','paid','confirmed','airbnb','airbnb','feb-fixture');
insert into public.calendar_blocks(provider,external_id,ical_uid,start_date,end_date,summary,status,object_kind)values
('booking','long-fixture','long-fixture','2026-12-21','2026-12-28','CLOSED - Not available','confirmed','technical_block'),
('booking','start-fixture','start-fixture','2026-12-31','2027-01-04','CLOSED - Not available','confirmed','technical_block'),
('booking','real-fixture','real-fixture','2027-01-07','2027-01-08','CLOSED - Not available','confirmed','technical_block'),
('airbnb','jan-fixture','jan-fixture','2027-01-23','2027-01-24','Reserved','confirmed','reservation'),
('airbnb','feb-fixture','feb-fixture','2027-02-13','2027-02-14','Reserved','confirmed','reservation');
