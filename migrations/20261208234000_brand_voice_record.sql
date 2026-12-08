-- SPDX-License-Identifier: AGPL-3.0-only
--
-- 20261208234000 brand voice record (#2715, spec #2712; CS-2.20, CS-2.21).
--
-- A client's brand voice answers live on the client's record: a record of the
-- `agency` preset's `brand_voice` type, joined to the client's record by one
-- `brand_voice` link, with one field per v5 question code (value json) and the
-- questionnaire version (text), every field owned by `questionnaire.answer`
-- (write mode `operation`), so a generic `record.update` never writes one.
-- Every field lives in `data` (no slot): no view filters or sorts an answer.
--
-- Metadata rows only (ADR 0030), as the service type's migration
-- (20261208180000) is: no table, column, index, function, grant or policy
-- changes, and `record_links` is untouched (a brand voice link never ends).
-- It writes the type for each business that has the client type; any other
-- business gets the same rows with its first answer (`installBrandVoiceType`,
-- `packages/core-records/src/voice/brand-voice-type.ts`), and
-- `tests/records/brand-voice-install.test.ts` holds the two alike. The field
-- list is generated from the v5 definition (`brandVoiceFields`), and
-- `tests/records/brand-voice-migration-rows.test.ts` checks it row for row:
-- question codes never change, and a new version is a new migration.

insert into public.record_types (business_id, id, key, name, origin, retention_class)
select t.business_id, gen_random_uuid(), 'brand_voice', 'Brand voice', 'preset', 'work'
  from public.record_types t
 where t.key = 'client'
   and not exists (
     select 1 from public.record_types b
      where b.business_id = t.business_id and b.key = 'brand_voice'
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
      ('q_9b3091711feb', 'What name does your business use publicly?'),
      ('q_a51c4298157c', 'What products or services do you offer?'),
      ('q_e63dcb08db96', 'What do customers want from this service?'),
      ('q_05268226b798', 'What problem or unmet desire brings people to you?'),
      ('q_629253e77376', 'How does that problem or unmet desire make them feel?'),
      ('q_ee7e8763abf1', 'Why is it simply wrong that anyone should have to put up with this?'),
      ('q_979a98502977', 'In one sentence, show them you understand what they are going through.'),
      ('q_786d201f2d85', 'Now the proof: why can you actually solve it?'),
      ('q_7a30ef82910b', 'What are the three or four steps, from first getting in touch to being helped?'),
      ('q_962ec72f0330', 'What is the one action you want someone to take?'),
      ('q_0b53ad848858', 'And for someone not ready yet, what smaller step could they take instead?'),
      ('q_0cc9ec8270df', 'If they leave this problem unresolved, what happens over time?'),
      ('q_94458ec47e58', 'What practical changes do customers gain?'),
      ('q_da829335bf69', 'How do customers see themselves differently afterwards?'),
      ('q_7ae636034949', 'Who should be in the photos?'),
      ('q_c4d7fa131a60', 'Which spaces should we show?'),
      ('q_c7491ecf0ed1', 'Which moments with customers should we capture?'),
      ('q_358ebad9bb6a', 'Is there anything we must not photograph?'),
      ('q_5ff15c0dfb3e', 'Should the photos feel warm and personal, or clean and clinical?'),
      ('q_72f543ba78a3', 'Which brands, in any field, do you admire for how they look?'),
      ('q_d6d990af290b', 'Which colours should show up in the photos, and which should we avoid?'),
      ('q_48059a722bb2', 'Where will the photos be used?'),
      ('q_cc1b1349446c', 'What do we need to know for the shoot day?'),
      ('q_2f6638f460a7', 'Will the people in the photos agree to be photographed for your marketing?'),
      ('q_e7de5a7208d5', 'Should a founder appear in your communications?'),
      ('q_115e108b786e', 'Who should messages normally come from?'),
      ('q_c96985d39b1e', 'What sign-off should we use for each type of message?'),
      ('q_942948ab6b8a', 'Which paragraph sounds most like your business?'),
      ('q_dd96fa0be535', 'Which paragraph would your business never send?'),
      ('q_661dc8348ba6', 'Tick the words that sound like you. Leave the rest.'),
      ('q_a894ccdd49c4', 'Now tick any that would be flat wrong.'),
      ('q_efe0f0f3bbbb', 'Formal or casual?'),
      ('q_d98c35cfcaa6', 'Warm or matter-of-fact?'),
      ('q_949ef2f80f2c', 'Plain words or the proper terms?'),
      ('q_43dc4c95e546', 'Premium or value?'),
      ('q_1d0687f8e3aa', 'Calm or urgent?'),
      ('q_5c8a21d5afc8', 'Serious or light?'),
      ('q_cb6c36bd0bab', 'Do you use people''s first names when you write to them?'),
      ('q_42ee3c3cbef8', 'Are contractions fine ("we''ll", "you''re", "it''s")?'),
      ('q_8770dd45f433', 'Is humour ever alright in your marketing?'),
      ('q_45bb62d83ea2', 'Do you ever write in the first person ("I" rather than "we")?'),
      ('q_28af6046c839', 'Do you want questions used as headlines?'),
      ('q_58a579b6bf17', 'Are exclamation marks acceptable?'),
      ('q_024dd86890e1', 'Is there a phrase you often say to customers?'),
      ('q_270322b82284', 'Why should someone choose your business?'),
      ('q_0d86fa073fe9', 'Finish this: people choose us over the alternative because…'),
      ('q_48493be6c873', 'And finish this: people leave us for someone else when…'),
      ('q_8a5b3385e24b', 'Is price ever part of why people choose you?'),
      ('q_f9fc03ee668a', 'Which practical reasons make you easy to reach?'),
      ('q_2eb5c221f61d', 'Which of those practical reasons should people remember first?'),
      ('q_ea80d2c0e649', 'What common belief in your field do you think is wrong?'),
      ('q_b1dd47d343f7', 'What do you believe or do instead?'),
      ('q_218b8b512372', 'What do you call the people you serve?'),
      ('q_48ec1ec694ad', 'Do you have a tagline you want used every time?'),
      ('q_1ae197140bda', 'Which of these price words may we use when they are true?'),
      ('q_034e9f384b08', 'Can we ever name a competitor?'),
      ('q_588d0637db70', 'Complete your voice boundaries.'),
      ('q_7ea8edccd7fb', 'Are there topics or causes we must avoid associating with your business?'),
      ('q_10130ee62b92', 'Are there topics or causes you want your business to support?'),
      ('q_8bb658771fa7', 'Why did you start this business?'),
      ('q_86eccd95955f', 'Is there something or someone you would name as the thing standing in their way?'),
      ('q_8c87c74b68d1', 'What could you promise that would settle their biggest worry about starting?'),
      ('q_b839c704d1ae', 'Write a short summary of what you do.'),
      ('q_3b3c99032624', 'Which places or regions do you serve?'),
      ('q_79e6caaaa1b5', 'Who would you like to attract more of?'),
      ('q_f24afd35d2cb', 'Who would you like to attract fewer of?'),
      ('q_0e7d828f3a11', 'Do people travel to reach you?'),
      ('q_ef68d647730a', 'Who usually makes contact?'),
      ('q_ce45a5891401', 'Do people usually compare you against others before deciding?'),
      ('q_fbe64a037b06', 'Is there a moment in someone''s life that triggers needing you?'),
      ('q_a4b9b5914579', 'Is there a seasonal pattern?'),
      ('q_87a893207fdf', 'Are there areas you want more work from?'),
      ('q_c2abce257fe3', 'Do other businesses or organisations refer work to you?'),
      ('q_c2d5bcdbf1eb', 'Tick every question you hear more than once a week.'),
      ('q_c9f1b12b7c29', 'How do you answer those common questions?'),
      ('q_15281c26a0d1', 'Is there a question you dread being asked?'),
      ('q_3e1828b09041', 'Do people arrive with a wrong idea about what you do?'),
      ('q_8997a265d2f4', 'Do people say they have been putting it off?'),
      ('q_b4426c11fe88', 'Do enquiries ever go quiet after the first reply?'),
      ('q_c12a4f06c3f4', 'Write down the words people actually use for what you do, including the ones that are technically wrong.'),
      ('q_9ff033bc2f9c', 'Do people ever ask for something by the wrong name?'),
      ('q_9d9133b7465b', 'What happens first when a new enquiry arrives?'),
      ('q_c73049d1f561', 'Do you follow up when an enquiry goes quiet?'),
      ('q_efa94d473048', 'How many times do you normally follow up?'),
      ('q_49c116fe98d6', 'What is the registered legal name of the business?'),
      ('q_eb771b31ec63', 'Does the business have an Australian Business Number (ABN)?'),
      ('q_3f3c41c75dd6', 'Is the business a not-for-profit organisation?'),
      ('q_5698ba914d67', 'What industry or field are you in?'),
      ('q_47ba4c65b0a2', 'What are your business locations and addresses?'),
      ('q_a88e5e89e29b', 'How do you serve customers?'),
      ('q_2b70c1bf1c73', 'What would you like this voice system to write first?'),
      ('q_66fc70b8bd04', 'What other things would you like this voice system to write?'),
      ('q_09503b7b1228', 'Is there a natural first thing for a new person to buy or try?'),
      ('q_5be412785941', 'Are you launching or changing an offer this year?'),
      ('q_1142bd7a180f', 'How is your pricing shaped? Tick all that apply.'),
      ('q_ee397d1525e7', 'What are the typical prices of your main offers?'),
      ('q_174eda8790ce', 'Do you offer a guarantee or warranty?'),
      ('q_dbdf245919aa', 'When you share prices, are they GST inclusive or exclusive?'),
      ('q_4b828547c3dd', 'Who signs off anything that goes out publicly?'),
      ('q_85b3ba735b96', 'Are there claims you are legally not allowed to make?'),
      ('q_e9032804adbb', 'Which parts of customer feedback may we publish?'),
      ('q_765ef2f22435', 'Where may we advertise prices?'),
      ('q_a81ea45c708d', 'Which qualifications, memberships, licences or registrations may we name?'),
      ('q_9a6524ca7cd6', 'What accessibility or cultural requirements must your writing meet?'),
      ('q_a48d330b11bb', 'What negative outcome would be unfair or too strong for us to suggest in your writing?'),
      ('q_0c7953d0c7c9', 'Is there anything someone has said about you that you would be glad to see quoted?'),
      ('q_95fca15d87ef', 'May we use a first name and initial with a quote?'),
      ('q_81ed21e4f9d5', 'Do you hold written consent?'),
      ('q_1d6168d3bdfd', 'Which numbers about your work may we quote?'),
      ('q_250f88badafa', 'Which brands or partners may we name publicly?'),
      ('q_5076076cfef3', 'Which of these are you on?'),
      ('q_a8b27b0bc123', 'If someone has done this work for you before, what went wrong?'),
      ('q_148530924a89', 'Is there anything we have not asked that we should have?'),
      ('q_7c6044983919', 'Is the business licensed or registered with a regulator?'),
      ('q_c6488fff8397', 'Do advertised prices have additional fees or conditions?'),
      ('q_263d5cddfaf8', 'If someone Googles your main service in your area, not your business name, does your business come up on the first page?'),
      ('q_20047e1e0a37', 'In the last three months, have you run ads or a campaign aimed at a specific type of new customer?'),
      ('q_daa716b80be6', 'Are most of the new people who contact you the kind of customer you actually want?'),
      ('q_0a8a6cfa50e9', 'Does the top of your home page say, in plain words, what you do, before anyone scrolls?'),
      ('q_8285e31b60b7', 'Are the photos on your website of your own work and people, rather than stock images?'),
      ('q_0deb748fee55', 'Does your website show proof from real customers, such as reviews, testimonials or case studies?'),
      ('q_3cdb170cf771', 'When someone lands on your website, is there an obvious button to call or enquire before they scroll?'),
      ('q_137b5b5d0a7f', 'Does your website offer a specific first step, such as a free quote, consult or assessment, rather than just ''contact us''?'),
      ('q_371af84e1718', 'Do all your enquiries, including missed calls and social messages, end up in one list or system?'),
      ('q_5f7c9d3375e4', 'During business hours, does a person get back to new enquiries within an hour?'),
      ('q_be966ce68bf5', 'If someone enquires or gets a quote but doesn''t go ahead, do you follow them up at a set time?'),
      ('q_36a437a9a9c7', 'Can you see at any time which enquiries are still open and what the next step is for each?'),
      ('q_d80ba2e30e59', 'Do customers hear from you between purchases, such as an email, a check-in or an offer, at least a few times a year?'),
      ('q_bbe83e3d55e6', 'Do you offer existing customers a clear next thing to buy, such as a service plan, renewal, top-up or follow-on job?'),
      ('q_93a919b93258', 'After a job or sale, do you check in to make sure the customer got what they needed?'),
      ('q_6f3600d051a1', 'Is asking the customer for a review a standard step after every job or sale?'),
      ('q_307c6018d174', 'When a customer tells you they''re happy, do you ask them to recommend you to someone else?'),
      ('q_78d3183b3f8a', 'Do you give customers a reason to refer you, such as a thank-you gift, a discount or a referral offer?'),
      ('q_f63b87ce2153', 'Do you record where each new enquiry came from, such as Google, social, a referral or an ad?'),
      ('q_d57866584969', 'Can you tell from your records which enquiries turned into paying customers?'),
      ('q_3ab0d66ca657', 'Do you look at your marketing numbers, such as enquiries by channel or cost per lead, at least once a month?'),
      ('q_f3454c2d9041', 'Over the last few months, has your marketing kept going in the weeks you were flat out?'),
      ('q_ff438c880edf', 'Is there a plan or calendar, written down, for what marketing goes out over the next month?'),
      ('q_931afaea6679', 'Do you have one up-to-date list of all your customers, with contact details, that you could use today?'),
      ('q_42b7a4e751af', 'Name an organisation (any field) whose writing you would like to sound like.'),
      ('q_2372a45964c7', 'Are there words on your website right now that you have never liked?'),
      ('q_4cc6d26e58d2', 'Is there anything in your history we should steer clear of?'),
      ('q_80adf364493d', 'When someone first contacts your business, what do they usually say?'),
      ('q_f8993ca065c4', 'Is there jargon on your website that people would not use themselves?'),
      ('q_74942ad6f23a', 'How do people describe their problem in their own words?'),
      ('q_42671301b134', 'Tell us about a piece of work you are proud of.')
    ) as f (key, label)
 where t.key = 'brand_voice'
   and not exists (
     select 1 from public.field_defs d
      where d.business_id = t.business_id and d.record_type_id = t.id and d.key = f.key
   );
