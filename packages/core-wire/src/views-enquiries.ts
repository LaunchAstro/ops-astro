// SPDX-License-Identifier: AGPL-3.0-only
//
// `enquiry.list`'s answer (#3342): the messages a form outside the app sent about one client.

/** One message, as a stranger typed it: nothing in it was checked. */
export interface EnquiryView {
  readonly id: string;
  readonly receivedAt: string;
  /** Why it stands at this client: it made the lead, or its email, phone or business name was known. */
  readonly matchedBy: 'new' | 'email' | 'phone' | 'name';
  readonly name: string;
  readonly email: string;
  readonly phone: string;
  readonly businessName: string;
  readonly interest: string;
  readonly howHeard: string;
  readonly message: string;
  readonly page: string;
  readonly source: string;
  readonly attribution: Readonly<Record<string, string>>;
  readonly answers: readonly { readonly question: string; readonly answer: string }[];
  /** Questions answered whose answers this reader may not see. */
  readonly withheld: readonly string[];
}

export interface EnquiryListResult {
  readonly ok: true;
  readonly clientId: string;
  readonly enquiries: readonly EnquiryView[];
}
