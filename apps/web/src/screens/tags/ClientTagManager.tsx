// SPDX-License-Identifier: AGPL-3.0-only
import { useState, type ReactElement } from 'react';
import type { ClientTagListResult } from '../../../../../packages/core-wire/src/index.ts';
import type { ContactWrite } from '../contacts/contact-write.ts';

type Tag = ClientTagListResult['tags'][number];
interface Props {
  readonly tags: readonly Tag[];
  readonly write: ContactWrite;
  readonly onChanged: () => void;
}

/** Opens the business-wide controls only when the parent has read management authority. */
export function ClientTagManagement(props: Props): ReactElement {
  const [managing, setManaging] = useState(false);
  return (
    <>
      <button
        type="button"
        className="btn"
        data-manage-client-tags
        aria-expanded={managing}
        disabled={props.write.busy}
        onClick={() => setManaging(!managing)}
      >
        Manage tags
      </button>
      {managing ? <ClientTagManager {...props} /> : null}
    </>
  );
}

/** Renaming keeps every assignment; deletion requires confirmation of the business-wide effect. */
export function ClientTagManager({ tags, write, onChanged }: Props): ReactElement {
  const [deleting, setDeleting] = useState<Tag | null>(null);
  const remove = (): void => {
    if (deleting === null) return;
    write.send(
      'client_tag.delete',
      { tagRecordId: deleting.recordId, expectedRevision: deleting.revision },
      () => {
        setDeleting(null);
        onChanged();
      },
    );
  };
  return (
    <div aria-label="Manage client tags">
      <p className="card__sub">Changes apply to every client using the tag.</p>
      {tags.map((tag) => (
        <TagEditor
          key={`${tag.recordId}:${String(tag.revision)}`}
          tag={tag}
          write={write}
          onChanged={onChanged}
          onDelete={() => setDeleting(tag)}
        />
      ))}
      {deleting === null ? null : (
        <div role="alertdialog" aria-label="Delete client tag">
          <p>Delete {deleting.name} from every client?</p>
          <button
            type="button"
            className="btn btn--danger"
            data-confirm-tag-delete
            disabled={write.busy}
            onClick={remove}
          >
            Delete tag
          </button>
          <button
            type="button"
            className="btn"
            disabled={write.busy}
            onClick={() => setDeleting(null)}
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}

function TagEditor({
  tag,
  write,
  onChanged,
  onDelete,
}: {
  readonly tag: Tag;
  readonly write: ContactWrite;
  readonly onChanged: () => void;
  readonly onDelete: () => void;
}): ReactElement {
  const [name, setName] = useState(tag.name);
  return (
    <div className="tf__row">
      <input
        className="input"
        aria-label={`Name for ${tag.name}`}
        data-tag-name={tag.recordId}
        value={name}
        maxLength={40}
        disabled={write.busy}
        onChange={(event) => setName(event.target.value)}
      />
      <button
        type="button"
        className="btn"
        data-tag-rename={tag.recordId}
        disabled={write.busy || name.trim() === '' || name === tag.name}
        onClick={() =>
          write.send(
            'client_tag.rename',
            { tagRecordId: tag.recordId, name: name.trim(), expectedRevision: tag.revision },
            onChanged,
          )
        }
      >
        Rename
      </button>
      <button
        type="button"
        className="btn"
        data-tag-delete={tag.recordId}
        disabled={write.busy}
        onClick={onDelete}
      >
        Delete
      </button>
    </div>
  );
}
