# Questionnaire releases

A client questionnaire's questions stay revisable: a wording or option change
is a new release, never an edit of a live one. Each release is content, a
mapping from the release before it, and a few lines that register it. No new
code is needed for a revision.

## What the registry holds

`packages/core-records/src/voice/releases.ts` keeps every released definition,
looked up by form and version, and marks one release current per form. The
brand voice form (`brand-voice`) ships `voice-2026-10-22-v5` as current, and
the website onboarding form (`website-onboarding`, registered in
`website-definition.ts`) ships `website-2026-11-30-v1`. A website answer, submit
and read follow the same release rules; moving a client's website answers to a
later release has no command yet.

- A new client's first answer starts on the current release.
- A client with answers keeps answering the release they are on. Their answers
  and submissions keep the version they were given on.
- A teammate holding `questionnaire:manage` at the client moves them to a later
  release with `questionnaire.upgrade` ([API](API.md)). Each answer whose
  question is unchanged is carried onto a new record of the later release. A
  changed question starts unanswered. The earlier record stays on the client,
  read only, with its history, and `questionnaire.get` returns it under
  `earlier`.

A question is unchanged when its source id, prompt, kind, control, choice
source and option labels are the same in both releases. Its option codes are
translated through the mapping. Where the mapping names none, a code that reads
the same label in both releases is kept. The code is never matched by its
words. A carried answer that fails its question's check in the later release
(for example a choice built from a question that changed) is left behind too.

## Cutting a release

1. **Content.** Add the new bank as a content file beside the current one
   (`packages/core-records/src/voice/questionnaire-v6.json` and, if it takes
   display overrides, `questionnaire-v6-display.json`). Give it a new version,
   `voice-YYYY-MM-DD-vN`, the shape the submissions table checks. Question and
   option codes never change inside a release; a question that changes meaning
   takes a new code.
2. **Digest test.** Copy `tests/records/voice-bank-digest.test.ts` for the new
   file, so the copy is proven against its source byte for byte.
3. **Mapping.** For each unchanged question whose option codes moved, map each
   earlier code to its new one, keyed by the question's source id:

   ```ts
   const V6_MAPPING = {
     from: 'voice-2026-10-22-v5',
     options: { 'brand-12': { opt_old_code: 'opt_new_code' } },
   };
   ```

   Keep it in a JSON file beside the bank. Questions whose codes did not move
   need no entry.

4. **Register it.** In the module that loads the bank, call
   `registerQuestionnaireRelease({ form: BRAND_VOICE_FORM, definition, mapping, current: true })`.
   Registering checks the mapping against the release it follows and throws,
   naming the question, when a mapped code is missing from either release,
   when it maps one label onto another, when an unchanged question's moved
   code has no entry, or when two of an unchanged question's options would land
   on one code. A broken mapping fails the module's load, so every test
   that imports it goes red.
   Before `current: true`, finish the voice app copy or remap its export: the
   export is keyed by v5's codes, and `questionnaire.import` checks answers
   against the current release.
5. **Mapping test.** Write a test that carries a fixture client's answers from
   the earlier release with `carryVoiceAnswers` and names what is carried and
   what is left behind, as `tests/records/brand-voice-upgrade-carry.test.ts`
   does for two made-up releases.
6. **Readiness count.** A client may submit once 80 percent of the release's
   questions are answered (`voiceReadiness`). Write the new count in the
   test that pins it (`tests/records/voice-readiness.test.ts`), and say in
   the pull request how many questions a moved client keeps and how many they
   still need.

The release's fields are added to a business's brand voice type when a
client's first record of that release is made (an upgrade, or a new client's
first answer). A migration that writes them ahead, as
`20261208235500_brand_voice_record` does for v5, is optional.

Releasing does not move anyone. Clients stay where they are until a teammate
runs `questionnaire.upgrade` for each, by hand for now.

## Another form

A second form, such as the website onboarding questionnaire, registers its own
releases under its own form name with the same call. Its versions, current
release and mappings are separate from the brand voice form's.
