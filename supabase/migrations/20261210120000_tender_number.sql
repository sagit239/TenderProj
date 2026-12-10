-- Tender number (ADR-44): an optional text field next to the name, as it appears in the tender
-- documents. Text, so letters, dashes, slashes and leading zeros are kept as typed. The uuid stays
-- the internal id. Existing tenders get no number (nothing is taken from their names).

alter table public.tenders
  add column tender_number text
    check (
      tender_number is null
      or (length(tender_number) between 1 and 50 and tender_number = btrim(tender_number))
    );

insert into public.app_migrations (name) values ('20261210120000_tender_number')
  on conflict (name) do nothing;
