// An app's name and logo, as users see them in the Journear Passport sign-in and approval popups. Both are immediate
// owner writes (not in a frozen org). The name is a setting row: the save bar slides up at the first change (Discard,
// Save); an empty name is flagged once the field is left. The logo goes as the raw image (`application/octet-stream`) at the settings version; the page
// checks the type and size the console checks before sending, and previews the chosen file from a data: URL (the
// CSP's img-src allows data:, never blob:). Journear re-encodes it to a 256 × 256 PNG.
import { hasAddressShape } from '@hana-id/console-core/address-shape';
import { useEffect, useState } from 'react';
import { postBytes, postJson, apiPath, withQuery } from '../../api.ts';
import { useTouched, useWrite } from '../../lib.tsx';
import { Callout, ConfirmButton, Field, Panel, SaveBar, SettingRow, Why, WriteNote } from '../../ui.tsx';
import { AppTile, useApp } from '../Apps.tsx';

const TYPES = ['image/png', 'image/jpeg', 'image/webp'];

/**
 * D967, D970: a name stored before the app-name rule refused wallet-address shapes, which Journear's pages show users as
 * "Unnamed app" (the API keeps it as it is; renaming fixes it).
 */
export const UNNAMED_NOTE = 'Users see this name as “Unnamed app” because it looks like a wallet address. Rename it.';
/** The same for a member who isn't an owner, in an organisation that isn't frozen. */
export const UNNAMED_NOTE_ASK = 'Users see this name as “Unnamed app” because it looks like a wallet address. Ask an owner to rename it.';
/**
 * The same for every member of a frozen organisation (owners included): nobody can rename it until Journear unfreezes
 * it, so it sends them to Journear in the console's words for a frozen organisation (2026-12-07, D970).
 */
export const UNNAMED_NOTE_FROZEN =
  'Users see this name as “Unnamed app” because it looks like a wallet address. Journear has frozen this organisation, so the name can’t be changed. Contact Journear.';
const MAX_BYTES = 512 * 1024;

/** Why a chosen file can't be a logo (checked again by the console), or null. */
export function logoProblem(f: File): string | null {
  if (!TYPES.includes(f.type)) return 'Choose a PNG, JPEG or WebP image (not SVG or GIF).';
  if (f.size > MAX_BYTES) return `That file is ${Math.ceil(f.size / 1024)} KiB: the limit is 512 KiB.`;
  return null;
}

function usePreview(file: File | null): { src: string | null; size: string | null } {
  const [out, setOut] = useState<{ src: string | null; size: string | null }>({ src: null, size: null });
  useEffect(() => {
    setOut({ src: null, size: null });
    if (!file || logoProblem(file)) return;
    let live = true;
    const r = new FileReader();
    r.onload = () => {
      if (!live || typeof r.result !== 'string' || !/^data:image\/(png|jpeg|webp);base64,/u.test(r.result)) return;
      const src = r.result;
      const img = new Image();
      img.onload = () => live && setOut({ src, size: `${img.naturalWidth} × ${img.naturalHeight} px` });
      img.onerror = () => live && setOut({ src: null, size: null });
      img.src = src;
    };
    r.readAsDataURL(file);
    return () => {
      live = false;
    };
  }, [file]);
  return out;
}

export function Branding() {
  const ctl = useApp();
  const { app, owner, frozen, org } = ctl;
  const w = useWrite();
  const named = useWrite();
  const touched = useTouched<'name'>();
  const [name, setName] = useState(app.name);
  const nameBad = !name.trim();
  const renamed = name.trim() !== app.name;
  const [file, setFile] = useState<File | null>(null);
  const problem = file ? logoProblem(file) : null;
  const preview = usePreview(file);
  const can = owner && !frozen;
  return (
    <div className="stack">
      <Panel title="Name" description="Shown to users in the popups: “Signing in to {name} at {origin}”.">
        {hasAddressShape(app.name) ? (
          <Callout tone="warn" role="note" className="unnamed-note">
            {frozen ? UNNAMED_NOTE_FROZEN : owner ? UNNAMED_NOTE : UNNAMED_NOTE_ASK}
          </Callout>
        ) : null}
        {!can ? (
          <>
            <p className="strong">{app.name}</p>
            <Why>{owner ? 'The name can’t be changed while Journear has frozen the organisation.' : 'Only owners can rename the app.'}</Why>
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              touched.all();
              if (nameBad || !renamed) return;
              void named.run(async () => {
                await postJson(apiPath`/api/orgs/${org}/apps/${app.id}/profile`, { name, expectedVersion: app.settingsVersion });
                ctl.reload();
                return 'Renamed.';
              });
            }}
          >
            <div className="setting-list inset">
              <SettingRow title="App name" description="Up to 64 characters. Users see it when they sign in and approve." error={touched.seen('name') && nameBad ? 'Enter a name.' : undefined}>
                {(c) => <input {...c} className="jp-input wide" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} onBlur={touched.blur('name')} />}
              </SettingRow>
            </div>
            <WriteNote error={named.error} />
            <SaveBar
              count={renamed || nameBad ? 1 : 0}
              busy={named.busy}
              invalid={nameBad}
              onDiscard={() => {
                setName(app.name);
                touched.reset();
              }}
            />
          </form>
        )}
      </Panel>
      <Panel title="Logo" description="Shown next to the name in the popups and on the apps list. A PNG, JPEG or WebP, at most 512 KiB, 128 to 2048 px a side and nearly square. Journear stores it as a 256 × 256 PNG.">
        <div className="logo-row">
          <figure className="logo-figure">
            <AppTile name={app.name} logoUrl={app.logoUrl} size="lg" />
            <figcaption className="muted small">{app.logoUrl ? 'Current logo' : 'No logo yet: the initial is shown'}</figcaption>
          </figure>
          {preview.src && (
            <figure className="logo-figure">
              <img className="app-tile app-tile-lg" src={preview.src} alt="Preview of the chosen logo" width={48} height={48} />
              <figcaption className="muted small">New: {preview.size}</figcaption>
            </figure>
          )}
        </div>
        {!can ? (
          <Why>{owner ? 'The logo can’t be changed while Journear has frozen the organisation.' : 'Only owners can change the logo.'}</Why>
        ) : (
          <div className="form">
            <Field label="Logo file" error={problem}>
              {(c) => <input {...c} className="file-input" type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}
            </Field>
            <div className="form-actions">
              <button
                type="button"
                className="jp-btn jp-btn-primary"
                disabled={w.busy || !file || problem !== null}
                onClick={() =>
                  void w.run(async () => {
                    const bytes = new Uint8Array(await file!.arrayBuffer());
                    await postBytes(withQuery(apiPath`/api/orgs/${org}/apps/${app.id}/logo`, { expectedVersion: app.settingsVersion }), bytes);
                    ctl.reload();
                    setFile(null);
                    return 'Logo uploaded.';
                  })
                }
              >
                Upload the logo
              </button>
              {app.logoUrl && (
                <ConfirmButton
                  label="Remove the logo"
                  confirm="Remove it"
                  detail="Popups show the app’s initial instead."
                  busy={w.busy}
                  onConfirm={() =>
                    void w.run(async () => {
                      await postJson(apiPath`/api/orgs/${org}/apps/${app.id}/logo/remove`, { expectedVersion: app.settingsVersion });
                      ctl.reload();
                      return 'Logo removed.';
                    })
                  }
                />
              )}
            </div>
          </div>
        )}
        <WriteNote error={w.error} />
      </Panel>
    </div>
  );
}
