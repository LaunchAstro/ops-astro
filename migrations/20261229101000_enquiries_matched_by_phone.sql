-- SPDX-License-Identifier: AGPL-3.0-only
--
-- An enquiry may stand at a client because its phone number was known there (#3343), beside the
-- email address and the business name. No row changes: the rule only takes one value more.
alter table public.enquiries
  drop constraint enquiries_matched_by_check,
  add constraint enquiries_matched_by_check
    check (matched_by in ('new', 'email', 'phone', 'name'));
