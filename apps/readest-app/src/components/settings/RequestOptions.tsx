import React, { useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import {
  type CustomHeaders,
  formatCustomHeadersInput,
  hasCustomHeaders,
  parseCustomHeadersInput,
} from '@/utils/customHeaders';
import { parseExtraBody } from '@/utils/extraBody';
import { BoxedList, SettingLabel } from './primitives';

interface RequestOptions {
  customHeaders?: CustomHeaders;
  extraBody?: string;
}

/** The text typed in RequestOptionsFields, starting from a saved service's. */
export const useRequestOptions = (saved?: RequestOptions) => {
  const _ = useTranslation();
  const [headers, setHeaders] = useState(() => formatCustomHeadersInput(saved?.customHeaders));
  const [body, setBody] = useState(saved?.extraBody ?? '');
  const [headersError, setHeadersError] = useState('');
  const [bodyError, setBodyError] = useState('');

  /** What was typed; null, with the reason shown at the field, when it can't be used. */
  const read = (): RequestOptions | null => {
    const parsed = parseCustomHeadersInput(headers);
    const isValidBody = !!parseExtraBody(body);
    setHeadersError(parsed.error ?? '');
    setBodyError(isValidBody ? '' : _('Extra request fields must be a JSON object'));
    if (parsed.error || !isValidBody) return null;
    return {
      // Cleared headers stay {} rather than undefined: they sync, so other
      // devices drop them too.
      customHeaders:
        hasCustomHeaders(parsed.headers) || saved?.customHeaders ? parsed.headers : undefined,
      extraBody: body.trim() || undefined,
    };
  };

  return { headers, setHeaders, headersError, body, setBody, bodyError, read };
};

interface RequestOptionsFieldsProps {
  idPrefix: string;
  options: ReturnType<typeof useRequestOptions>;
  onEdit: () => void;
  headersPlaceholder: string;
  headersHint?: string;
  bodyPlaceholder: string;
  bodyHint?: string;
}

/** The custom headers and extra request fields of the user's own AI or TTS service. */
const RequestOptionsFields: React.FC<RequestOptionsFieldsProps> = ({
  idPrefix,
  options,
  onEdit,
  headersPlaceholder,
  headersHint,
  bodyPlaceholder,
  bodyHint,
}) => {
  const _ = useTranslation();

  const field = (
    id: string,
    label: string,
    value: string,
    setValue: (value: string) => void,
    placeholder: string,
    hints: (string | undefined)[],
    error: string,
  ) => (
    <div className='flex flex-col gap-2 py-3 pe-4'>
      <SettingLabel as='label' htmlFor={id}>
        {label}
      </SettingLabel>
      <textarea
        id={id}
        dir='ltr'
        className='textarea textarea-sm eink-bordered w-full font-mono'
        rows={4}
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          onEdit();
        }}
        placeholder={placeholder}
        autoCapitalize='off'
        autoCorrect='off'
        spellCheck={false}
      />
      {hints.map(
        (hint) =>
          hint && (
            <p key={hint} className='text-base-content/65 text-[0.85em]'>
              {hint}
            </p>
          ),
      )}
      {error && <p className='text-error text-[0.85em]'>{error}</p>}
    </div>
  );

  return (
    <BoxedList title={_('Advanced')}>
      {field(
        `${idPrefix}-headers`,
        _('Custom Headers (optional)'),
        options.headers,
        options.setHeaders,
        headersPlaceholder,
        [_('Add one header per line using "Header-Name: value".'), headersHint],
        options.headersError,
      )}
      {field(
        `${idPrefix}-extra-body`,
        _('Extra Request Fields (optional)'),
        options.body,
        options.setBody,
        bodyPlaceholder,
        [_('Add a JSON object to each request. Set a field to null to leave it out.'), bodyHint],
        options.bodyError,
      )}
    </BoxedList>
  );
};

export default RequestOptionsFields;
