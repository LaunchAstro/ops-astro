-- SPDX-License-Identifier: AGPL-3.0-only
-- Each call checks whether its login has an ending in this business.
-- Endings are retained, so index the complete lookup rather than the owed work.

create index access_endings_login on public.access_endings (business_id, login_id);
