-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261229110100 a voice pack's page in Docs (#2934, spec #2711).
--
-- Publishing a client's voice pack also files one ordinary Docs page in that client's folder, in
-- the same transaction (`packages/core-records/src/docs/pack-page.ts`). A teammate edits it as any
-- page; the pack itself, and what the client reads, never change by it.
--
-- **The page keeps its client by a key of its own.** A page can be moved to any folder of the
-- business, so its folder does not say whose text it holds. `client_id` and `voice_pack_id` are
-- set once, at the insert: the application role holds no update on either, and no command a person
-- or an agent sends names them. A page without them is an ordinary page.
--
-- **Its client's pack alone.** The pack's key is held with the client's, so a page cannot name one
-- client and another's pack. A pack has at most one page.
--
-- **It goes with its client, wherever it lies.** Erasing the client's record takes its packs
-- (20261229105000), and a pack now takes its page, which takes every saved version of it
-- (20261213102200). Removing the client by hand takes the page by the client's key too.

alter table public.brand_voice_packs
  add constraint brand_voice_packs_client_id_key unique (business_id, client_id, id);

alter table public.docs_pages
  add column client_id uuid,
  add column voice_pack_id uuid,
  add constraint docs_pages_client_fkey foreign key (business_id, client_id)
    references public.clients (business_id, id) on delete cascade,
  add constraint docs_pages_voice_pack_fkey foreign key (business_id, client_id, voice_pack_id)
    references public.brand_voice_packs (business_id, client_id, id) on delete cascade,
  add constraint docs_pages_voice_pack_whole
    check ((client_id is null) = (voice_pack_id is null));

create unique index docs_pages_one_per_voice_pack
  on public.docs_pages (business_id, client_id, voice_pack_id)
  where voice_pack_id is not null;
