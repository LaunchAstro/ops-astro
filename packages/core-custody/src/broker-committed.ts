// SPDX-License-Identifier: AGPL-3.0-only

/** A call's committed amount: its actual once settled, its hold while held, else nothing. */
export const COMMITTED = `case when m.state = 'settled' then m.actual_minor
                        when m.state in ('reserved', 'dispatched', 'liability_unknown')
                          then m.reserved_minor
                        else 0 end`;
