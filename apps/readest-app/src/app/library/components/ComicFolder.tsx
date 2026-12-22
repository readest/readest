import { useEffect, useRef, useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { useEnv } from '@/context/EnvContext';
import { useLibraryStore } from '@/store/libraryStore';
import { eventDispatcher } from '@/utils/event';
import { folderPages } from '@/utils/comicFolder';
import { configureZip } from '@/utils/zip';
import type { ClosableFile } from '@/utils/file';

const path = (file: File) => file.webkitRelativePath.split('/').slice(1).join('/');
const byName = new Intl.Collator([], { numeric: true });
const compare = (a: File, b: File) => {
  const x = path(a).split('/'),
    y = path(b).split('/');
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const order = byName.compare(x[i]!, y[i]!);
    if (order) return order;
  }
  return x.length - y.length;
};
const prefix = 'urn:readest:comic-folder:';

export default function ComicFolder() {
  const _ = useTranslation();
  const { appService } = useEnv();
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reconnect, setReconnect] = useState('');
  const title = files[0]?.webkitRelativePath.split('/')[0] ?? '';
  const options = files.length
    ? useLibraryStore
        .getState()
        .library.filter(
          (b) =>
            !b.deletedAt &&
            b.format === 'CBZ' &&
            typeof b.metadata?.identifier === 'string' &&
            b.metadata.identifier.startsWith(prefix),
        )
    : [];
  useEffect(() => {
    const choose = () => input.current?.click();
    eventDispatcher.on('pick-comic-folder', choose);
    return () => eventDispatcher.off('pick-comic-folder', choose);
  }, []);
  const save = async () => {
    if (!files.length || !appService || busy) return;
    setBusy(true);
    try {
      const existing = options.find((b) => b.hash === reconnect);
      const id = existing?.metadata?.identifier || prefix + crypto.randomUUID();
      const name = existing?.sourceTitle || existing?.title || title;
      let positions: number[] | undefined;
      if (existing) {
        const { DocumentLoader } = await import('@/libs/document');
        const { file } = await appService.loadBookContent(existing);
        try {
          const { book } = await new DocumentLoader(file).open();
          try {
            const order = new Map(files.map((f, i) => [path(f), i]));
            positions = book.sections.map((s) => order.get(s.id) ?? -1);
            if (!positions.length || positions.includes(-1)) {
              setError(_('Some original pages are missing. Choose the complete folder.'));
              return;
            }
          } finally {
            await book.destroy?.();
          }
        } finally {
          await (file as ClosableFile).close?.();
        }
      }
      await configureZip();
      const { BlobReader, BlobWriter, ZipWriter, TextReader } = await import('@zip.js/zip.js');
      const zip = new ZipWriter(new BlobWriter(), { level: 0 });
      const xml = document.implementation.createDocument(null, 'ComicInfo');
      for (const [tag, value] of Object.entries({ Title: name, Web: id })) {
        const node = xml.createElement(tag);
        node.textContent = String(value);
        xml.documentElement.append(node);
      }
      await zip.add('ComicInfo.xml', new TextReader(new XMLSerializer().serializeToString(xml)), {
        lastModDate: new Date(1980, 0, 1),
      });
      for (const file of files)
        await zip.add(path(file), new BlobReader(file), {
          lastModDate: new Date(file.lastModified),
        });
      const archive = new File([await zip.close()], name + '.cbz', {
        type: 'application/vnd.comicbook+zip',
      });
      if (positions) folderPages.set(archive, positions);
      await eventDispatcher.dispatch('import-book-files', { files: [{ file: archive }] });
      dialog.current?.close();
    } catch {
      setError(_('Could not import this folder.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <input
        hidden
        type='file'
        ref={input}
        multiple
        {...{ webkitdirectory: '' }}
        onChange={(e) => {
          const selected = Array.from(e.target.files ?? []).filter(
            (f) =>
              !f.name.startsWith('.') &&
              !path(f).startsWith('__MACOSX/') &&
              /\.(jpe?g|png|gif|bmp|webp|svg|jxl|avif)$/i.test(f.name),
          );
          setFiles(selected.sort(compare));
          setError(selected.length ? '' : _('No supported images found.'));
          setReconnect('');
          e.target.value = '';
          dialog.current?.showModal();
        }}
      />
      <dialog
        className='bg-base-100 text-base-content m-auto w-[min(92vw,30rem)] rounded-xl p-4 backdrop:bg-black/60'
        aria-label={_('Comic Folder')}
        ref={dialog}
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
        onClose={() => setFiles([])}
      >
        <h2 className='truncate font-bold'>{title}</h2>
        {options.length > 0 && (
          <select
            className='select my-2 min-h-11 w-full'
            aria-label={_('Reconnect Folder')}
            disabled={busy}
            value={reconnect}
            onChange={(e) => {
              setReconnect(e.target.value);
              setError('');
            }}
          >
            <option value=''>{_('New Comic')}</option>
            {options.map((b) => (
              <option key={b.hash} value={b.hash}>
                {_('Reconnect')} · {b.title}
              </option>
            ))}
          </select>
        )}
        <ol className='my-3 max-h-[45dvh] list-inside list-decimal overflow-y-auto text-sm'>
          {files.map((file) => (
            <li key={path(file)} className='truncate py-1' title={path(file)}>
              {path(file)}
            </li>
          ))}
        </ol>
        {error && <p role='alert'>{error}</p>}
        <div className='mt-2 flex items-center justify-end gap-2'>
          <button
            className='btn btn-ghost min-h-11'
            disabled={busy}
            onClick={() => dialog.current?.close()}
          >
            {_('Cancel')}
          </button>
          <button
            className='btn btn-primary min-h-11'
            disabled={busy || !files.length}
            onClick={save}
          >
            {busy ? _('Importing...') : _('Import')} · {files.length}
          </button>
        </div>
      </dialog>
    </>
  );
}
