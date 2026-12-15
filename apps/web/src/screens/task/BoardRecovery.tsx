// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState, type ReactElement } from 'react';

/** Keyed by operation. Saving a recovery copy is part of every write.
 * Only show the panel once a write needs attention, then keep it during retry. */
export function BoardRecovery(props: { readonly busy: boolean; readonly children: ReactElement }) {
  const [offered, setOffered] = useState(!props.busy);
  useEffect(() => {
    if (!props.busy) setOffered(true);
  }, [props.busy]);
  return props.busy && !offered ? null : props.children;
}
