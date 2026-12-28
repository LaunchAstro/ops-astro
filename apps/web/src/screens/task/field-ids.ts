// SPDX-License-Identifier: AGPL-3.0-only
//
// The ids of the fields the dock's task panel and the task page both draw.
// The two can be open at once, and an id used twice lets a label name the
// other task's control. The dock's fields keep their plain ids; any other
// place that draws them names itself here, and its ids carry that name.

import { createContext, use } from 'react';

/** The place the fields are drawn in; null in the dock. */
export const FieldPlace = createContext<string | null>(null);

/** What turns a field's plain id into its id in this place. */
export function useFieldId(): (id: string) => string {
  const place = use(FieldPlace);
  return (id) => (place === null ? id : `${place}-${id}`);
}
