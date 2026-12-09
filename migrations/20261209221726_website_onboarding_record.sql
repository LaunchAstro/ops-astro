-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261209221726 website onboarding record.
--
-- A client's website onboarding answers live on the client's record, beside
-- the brand voice ones: a record of the `agency` preset's
-- `website_onboarding` type, joined to the client's record by one
-- `website_onboarding` link, with one field per question code of the website
-- form's v1 release (value json) and the questionnaire version (text), every
-- field owned by `questionnaire.answer` (write mode `operation`), so a generic
-- `record.update` never writes one. Every field lives in `data` (no slot).
--
-- Metadata rows only for the type (ADR 0030), as the brand voice migration
-- (20261208235500) is: `record_links` is untouched. It writes the type for
-- each business that has the client type; any other business gets the same
-- rows with its first website answer (`installWebsiteType`,
-- `packages/core-records/src/voice/website-type.ts`). The field list is
-- generated from the v1 definition (`websiteFields`), and
-- `tests/records/website-onboarding-store-install.test.ts` holds the two
-- alike and checks the list row for row.
--
-- Submissions of either form share `questionnaire_submissions`: `form` says
-- which, and every row written before this one, and every insert that names
-- none, is a brand voice submission. The application role still may only
-- select and insert.

alter table public.questionnaire_submissions
  add column form text not null default 'brand_voice',
  add constraint questionnaire_submissions_form_known
    check (form in ('brand_voice', 'website_onboarding'));

insert into public.record_types (business_id, id, key, name, origin, retention_class)
select t.business_id, gen_random_uuid(), 'website_onboarding', 'Website onboarding', 'preset',
       'work'
  from public.record_types t
 where t.key = 'client'
   and not exists (
     select 1 from public.record_types w
      where w.business_id = t.business_id and w.key = 'website_onboarding'
   );

insert into public.field_defs
  (business_id, id, record_type_id, key, label, value_type, slot, write_mode,
   owning_operation, escalating_operation, visibility_class, searchable,
   unique_value, origin)
select t.business_id, gen_random_uuid(), t.id, f.key, f.label,
       case when f.key = 'questionnaire_version' then 'text' else 'json' end, null,
       'operation', array['questionnaire.answer']::text[], null, 'internal', false, false,
       'preset'
  from public.record_types t
 cross join (values
      ('questionnaire_version', 'Questionnaire version'),
      ('q_70db2e6fdab0', 'Is this a new website, or replacing your current one?'),
      ('q_65407cc968d1', 'What is your current website address?'),
      ('q_1974d522ac5a', 'What should we keep from your current website?'),
      ('q_cf3acfb51776', 'What is the main thing you want visitors to do?'),
      ('q_caf06bcfefb7', 'Will the website name a registered health practitioner, such as a physio, psychologist or dentist?'),
      ('q_753d99645e17', 'What phone number goes on the website?'),
      ('q_b5c1d73a720d', 'What email address goes on the website?'),
      ('q_0e95a09d12eb', 'Where should website enquiries be sent?'),
      ('q_33ff8b38c4fc', 'What is your ABN?'),
      ('q_1687840a2247', 'Where are you located?'),
      ('q_9788b6cb4e58', 'Which days are you open?'),
      ('q_a7378384c005', 'Monday hours'),
      ('q_a03145a29a66', 'Tuesday hours'),
      ('q_ba2e4f40c383', 'Wednesday hours'),
      ('q_4d80692bfd1b', 'Thursday hours'),
      ('q_8a59509931d4', 'Friday hours'),
      ('q_793845cb93b6', 'Saturday hours'),
      ('q_a058e7e15c42', 'Sunday hours'),
      ('q_c1731adb2314', 'How do people book?'),
      ('q_31846e25bc4b', 'Which social media accounts should we link to?'),
      ('q_b5ff2158b416', 'Which of these policies do you already have?'),
      ('q_ce37787e2e02', 'Which pages do you want?'),
      ('q_a323f3783de5', 'What services do you offer?'),
      ('q_d3ca9cf3a615', 'What are your prices?'),
      ('q_a50bc8717156', 'Are there other ways people can pay?'),
      ('q_0b61e223581a', 'Any other questions the website should answer?'),
      ('q_e30658c4a667', 'Do you want a blog or news section?'),
      ('q_3ced8731d2dc', 'How should the home page headline read?'),
      ('q_b04ca498dace', 'What should the main button say?'),
      ('q_b70c120f9401', 'How much should each page say?'),
      ('q_ca29eaf6c37b', 'How should a service page start?'),
      ('q_4febb92a2f92', 'How should your About page read?'),
      ('q_35915bd38491', 'How strongly should the website sell?'),
      ('q_a852a7d80a3a', 'How local should the website sound?'),
      ('q_8c43b968b23c', 'Do you want an Acknowledgement of Country in the footer?'),
      ('q_c9f303cc2927', 'What brand material do you have?'),
      ('q_3f16d87ef9c3', 'Paste a Google Drive, Dropbox or OneDrive link to your logo.'),
      ('q_5cf0a4c7dcb7', 'No logo file to send? Agency Astro can make it, as a paid extra.'),
      ('q_32a5c2cb39b9', 'What are your brand colours?'),
      ('q_3502ff0ac224', 'Which fonts do you use?'),
      ('q_d93b4e551ac1', 'Paste a Google Drive, Dropbox or OneDrive link to your font files and licence.'),
      ('q_f7c5f02532d3', 'Which style suits you best?'),
      ('q_7ec6b208f945', 'Should the website be light or dark?'),
      ('q_3e6c8022f4ef', 'Where will your photos come from?'),
      ('q_f7eb83a31d33', 'Paste a Google Drive, Dropbox or OneDrive link to your photos.'),
      ('q_3cd1d5e0c86f', 'Any videos for the website?'),
      ('q_869b6a4befc6', 'Which websites do you like?'),
      ('q_89faa5abf1fb', 'Is there anything you do not want on your website?'),
      ('q_936ef8ebf7d8', 'Do you want your team on the website?'),
      ('q_bccf9bcaf732', 'How should team bios read?'),
      ('q_e0fe528a3411', 'Who is on your team?'),
      ('q_a1f6f4af979f', 'Paste a Google Drive, Dropbox or OneDrive link to your team headshots.'),
      ('q_dfaf6b1a752b', 'No headshots to send? Agency Astro can take them, as a paid extra.'),
      ('q_9ccf174222f3', 'Which customer quotes can we use?'),
      ('q_d8c25ace6b83', 'Do you want your Google reviews on the website?'),
      ('q_cc150a8dd698', 'Which projects or customer stories should we feature?'),
      ('q_559502b94da1', 'What would someone type into Google to find you?'),
      ('q_d08bc50b6a5c', 'Which suburbs or towns matter most to you?'),
      ('q_39d320512097', 'Who are your main competitors?'),
      ('q_72f7258a0548', 'Do you have a Google Business Profile?'),
      ('q_2855db02b4f3', 'What is your website address?'),
      ('q_d818351d16d4', 'Who controls your website address?'),
      ('q_2d2b1b31da21', 'Who should the new website address be registered to?'),
      ('q_c3170e206c66', 'Which company is your website address registered with?'),
      ('q_2389a37ef002', 'What email address is that account under?'),
      ('q_3b6f05c565e8', 'Do you use Cloudflare?'),
      ('q_c0fe530b4672', 'Who provides your business email?'),
      ('q_59d42d71695e', 'Do your email addresses use your website address, ending in @yourbusiness.com.au?'),
      ('q_d1cbfc148d89', 'What is your current website built on?'),
      ('q_397cb6d2449a', 'Who hosts your current website?'),
      ('q_3b4201b70639', 'Who can log in to your current website?'),
      ('q_064b980d6d59', 'Which of these do you already have?'),
      ('q_19ea34e82beb', 'Which Google account manages them?'),
      ('q_b691ffc6b970', 'What is your Google Ads customer ID?'),
      ('q_9d89aae7d43a', 'Which Facebook and Instagram accounts do you have?'),
      ('q_db9072d41ba2', 'Does anyone else hold or know any of these logins?'),
      ('q_bc883694afb8', 'Who are they?'),
      ('q_853c6ad1fef0', 'What should the website connect to?'),
      ('q_aae8563e73b5', 'Which booking system?'),
      ('q_0a56656f2091', 'Which customer system (CRM)?'),
      ('q_a07fed075b26', 'Which email marketing tool?'),
      ('q_749332e4efca', 'Which payment system?'),
      ('q_640abd31cdfb', 'Which live chat tool?'),
      ('q_99da76138ca3', 'Which business software?'),
      ('q_344ac934109f', 'What else should it connect to?'),
      ('q_ea118ebe9f89', 'Any other files for the website, such as your policies? Paste a Google Drive, Dropbox or OneDrive link.'),
      ('q_228a4bba99fb', 'Do you own the rights to everything you have sent?'),
      ('q_f87fc2800647', 'Who approves the website, and who is our day to day contact?'),
      ('q_084b8994b887', 'How quickly can you review drafts?'),
      ('q_e43fb5bd1b41', 'Is there anything else we should know?')
    ) as f (key, label)
 where t.key = 'website_onboarding'
   and not exists (
     select 1 from public.field_defs d
      where d.business_id = t.business_id and d.record_type_id = t.id and d.key = f.key
   );
