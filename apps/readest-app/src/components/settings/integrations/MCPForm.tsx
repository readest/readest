import clsx from 'clsx';
import React, { useEffect, useState } from 'react';
import { MdContentCopy } from 'react-icons/md';
import { useAuth } from '@/context/AuthContext';
import { useEnv } from '@/context/EnvContext';
import { useAppRouter } from '@/hooks/useAppRouter';
import { useTranslation } from '@/hooks/useTranslation';
import { getAPIBaseUrl } from '@/services/environment';
import { formatDate } from '@/utils/book';
import { writeTextToClipboard } from '@/utils/clipboard';
import { eventDispatcher } from '@/utils/event';
import { fetchWithAuth } from '@/utils/fetch';
import { navigateToLogin } from '@/utils/nav';
import SubPageHeader from '../SubPageHeader';
import { BoxedList, SettingsRow, Tips } from '../primitives';

interface MCPFormProps {
  onBack: () => void;
}

/** An AI app the user connected by signing in, from /api/mcp/apps. */
interface ConnectedApp {
  id: string;
  name: string;
  host: string;
  created_at: string;
}

const AccountMCPForm: React.FC<MCPFormProps> = ({ onBack }) => {
  const _ = useTranslation();
  const router = useAppRouter();
  const { appService } = useEnv();
  const { user } = useAuth();
  // Relative on the dev server.
  const serverUrl = new URL(`${getAPIBaseUrl()}/mcp`, window.location.href).href;
  // When the account's key was made: null without one, undefined until known.
  const [createdAt, setCreatedAt] = useState<string | null>();
  // The key itself, only right after it is made: the server keeps its hash.
  const [key, setKey] = useState('');
  // Busy from the start: opening the page looks the key up.
  const [busy, setBusy] = useState(true);
  // Null when they could not be loaded.
  const [apps, setApps] = useState<ConnectedApp[] | null>([]);

  const showError = (error: unknown) =>
    eventDispatcher.dispatch('toast', {
      message:
        error instanceof TypeError
          ? _('Please check your connection and try again.')
          : _('An error occurred'),
      type: 'error',
    });

  const requestKey = async (method: 'GET' | 'POST' | 'DELETE') => {
    setBusy(true);
    try {
      const response = await fetchWithAuth(`${serverUrl}/key`, { method });
      const body = (await response.json()) as { key?: string; created_at: string | null };
      setKey(body.key ?? '');
      setCreatedAt(body.created_at);
    } catch (error) {
      // The server may have replaced or deleted the key before the reply was lost.
      setKey('');
      setCreatedAt(undefined);
      showError(error);
    } finally {
      setBusy(false);
    }
  };

  const loadApps = async () => {
    try {
      const response = await fetchWithAuth(`${serverUrl}/apps`, { method: 'GET' });
      setApps((await response.json()).apps);
    } catch (error) {
      setApps(null);
      showError(error);
    }
  };

  const disconnect = async ({ id, name }: ConnectedApp) => {
    const question = _('Disconnect {{app}}? It will lose access to your library.', { app: name });
    if (!(await appService?.ask(question))) return;
    try {
      await fetchWithAuth(`${serverUrl}/apps/${id}`, { method: 'DELETE' });
      setApps((current) => current && current.filter((app) => app.id !== id));
    } catch (error) {
      showError(error);
    }
  };

  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    void requestKey('GET');
    void loadApps();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const changeKey = async (method: 'POST' | 'DELETE') => {
    const question =
      method === 'POST'
        ? _('Replace the key? Apps that use the current key will lose access.')
        : _('Delete the key? Apps that use the current key will lose access.');
    if (await appService?.ask(question)) {
      await requestKey(method);
    }
  };

  const copy = async (text: string) => {
    const copied = await writeTextToClipboard(text);
    eventDispatcher.dispatch('toast', {
      message: copied ? _('Copied to clipboard') : _('Could not copy to clipboard'),
      type: copied ? 'info' : 'error',
    });
  };

  const copyRow = (label: string, text: string) => (
    <SettingsRow
      label={label}
      description={
        // Left to right in every language, so that a long value is cut at its end.
        <span
          dir='ltr'
          className='block truncate [text-align:-webkit-match-parent] [text-align:match-parent]'
        >
          {text}
        </span>
      }
    >
      <button
        type='button'
        className='btn btn-ghost btn-sm eink-bordered touch-target'
        onClick={() => copy(text)}
        aria-label={`${_('Copy')} ${label}`}
      >
        <MdContentCopy className='h-4 w-4' />
      </button>
    </SettingsRow>
  );

  const config = JSON.stringify(
    {
      mcpServers: {
        readest: { type: 'http', url: serverUrl, headers: { Authorization: `Bearer ${key}` } },
      },
    },
    null,
    2,
  );
  const textButton = clsx(
    'eink-bordered touch-target h-10 rounded-lg px-4 text-sm font-medium',
    'transition-colors duration-150 disabled:opacity-50',
    'focus-visible:outline-hidden focus-visible:ring-2',
  );

  return (
    <div className='my-4 w-full'>
      <SubPageHeader
        parentLabel={_('Integrations')}
        currentLabel={_('MCP Server')}
        description={_('Let AI apps read your library, highlights and notes')}
        onBack={onBack}
      />
      <div className='space-y-5'>
        <BoxedList
          description={_('Add it to your AI app, then sign in to Readest when the app asks.')}
        >
          {copyRow(_('Server URL'), serverUrl)}
        </BoxedList>

        {!apps && (
          <BoxedList>
            <SettingsRow label={_('Connected Apps')}>
              <button
                type='button'
                className='btn btn-ghost btn-sm eink-bordered'
                onClick={loadApps}
              >
                {_('Try Again')}
              </button>
            </SettingsRow>
          </BoxedList>
        )}
        {!!apps?.length && (
          <BoxedList title={_('Connected Apps')}>
            {apps.map((app) => (
              <SettingsRow
                key={app.id}
                label={<bdi>{app.name}</bdi>}
                description={
                  <>
                    {formatDate(app.created_at)} · <bdi className='break-all'>{app.host}</bdi>
                  </>
                }
              >
                <button
                  type='button'
                  className='text-error min-h-11 shrink-0 cursor-pointer text-sm focus-visible:outline-2 focus-visible:outline-offset-2'
                  aria-label={`${_('Disconnect')} ${app.name}`}
                  onClick={() => disconnect(app)}
                >
                  {_('Disconnect')}
                </button>
              </SettingsRow>
            ))}
          </BoxedList>
        )}

        <BoxedList
          description={
            key
              ? _("Copy the key now. It won't be shown again.")
              : _('Only for apps that cannot sign in.')
          }
        >
          {key ? (
            copyRow(_('API Key'), key)
          ) : (
            <SettingsRow
              label={_('API Key')}
              description={
                user
                  ? createdAt && _('Created on {{date}}', { date: formatDate(createdAt) })
                  : _('Sign in to use it.')
              }
            >
              {!user && (
                <button
                  type='button'
                  className='btn btn-contrast btn-sm'
                  onClick={() => navigateToLogin(router)}
                >
                  {_('Sign in')}
                </button>
              )}
              {user && createdAt === undefined && !busy && (
                <button
                  type='button'
                  className='btn btn-ghost btn-sm eink-bordered'
                  onClick={() => requestKey('GET')}
                >
                  {_('Try Again')}
                </button>
              )}
              {user && createdAt === null && (
                <button
                  type='button'
                  className='btn btn-contrast btn-sm'
                  disabled={busy}
                  onClick={() => requestKey('POST')}
                >
                  {_('Create Key')}
                </button>
              )}
            </SettingsRow>
          )}
          {key && copyRow('mcp.json', config)}
        </BoxedList>

        {createdAt && (
          <div className='flex justify-end gap-2'>
            <button
              type='button'
              disabled={busy}
              className={clsx(textButton, 'hover:bg-base-200 focus-visible:ring-base-content/15')}
              onClick={() => changeKey('POST')}
            >
              {_('Replace')}
            </button>
            <button
              type='button'
              disabled={busy}
              className={clsx(
                textButton,
                'text-error hover:bg-error/10 focus-visible:ring-error/40',
              )}
              onClick={() => changeKey('DELETE')}
            >
              {_('Delete')}
            </button>
          </div>
        )}

        {/* Every field the server returns: see docs/mcp.md. */}
        <Tips title={_('AI apps can read')}>
          <li>
            {_(
              'Books: title, author, format, file fingerprint, group, reading status, progress, and the dates added and last read or changed',
            )}
          </li>
          <li>
            {_(
              'Book details: subtitle, publisher, publication date, language, identifier, subjects, series and description',
            )}
          </li>
          <li>
            {_(
              'Highlights and text copied to the notebook: the passage, your note, color, page, position and date',
            )}
          </li>
          <li>
            {_('The notebook of each book, and how many highlights, notes and bookmarks it has')}
          </li>
        </Tips>
        <Tips title={_('AI apps cannot read')}>
          <li>{_('Book files, covers and any other text of your books')}</li>
          <li>{_('Bookmarks, drawings, form entries and deleted items')}</li>
          <li>{_('Reading statistics, vocabulary and settings')}</li>
          <li>{_('Your email address, plan and connected services')}</li>
        </Tips>
        <Tips>
          <li>{_('AI apps cannot change anything in your library')}</li>
          <li>{_('Only what you sync to Readest Cloud is included')}</li>
          <li>{_('What an AI app reads is sent to its provider. Keep the key private.')}</li>
        </Tips>
      </div>
    </div>
  );
};

/**
 * Settings → Integrations → MCP Server: the key AI apps read the library with.
 * Starts over when the account changes, so that no key outlives its sign-in.
 */
const MCPForm: React.FC<MCPFormProps> = (props) => {
  const { user } = useAuth();
  return <AccountMCPForm key={user?.id} {...props} />;
};

export default MCPForm;
