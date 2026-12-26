import { useEffect, useState } from 'react';
import { BookMetadata } from '@/libs/document';
import {
  validateAndNormalizeDate,
  validateAndNormalizeLanguage,
  validateAndNormalizeSubjects,
  validateISBN,
  ValidationResult,
} from '@/utils/validation';
import { MetadataSource } from './SourceSelector';
import { searchMetadata } from '@/libs/metadata';
import { formatAuthors, formatTitle, getPrimaryLanguage } from '@/utils/book';
import { isSame, SERIES_FIELDS } from '@/utils/metadataEdits';
import { eventDispatcher } from '@/utils/event';
import { useTranslation } from '@/hooks/useTranslation';

export const useMetadataEdit = (metadata: BookMetadata | null, tags: string[]) => {
  const _ = useTranslation();
  const [editedMeta, setEditedMeta] = useState<BookMetadata>({} as BookMetadata);
  const [editedTags, setEditedTags] = useState<string[]>(tags);
  const [fieldSources, setFieldSources] = useState<Record<string, string>>({});
  const [lockedFields, setLockedFields] = useState<Record<string, boolean>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const [searchLoading, setSearchLoading] = useState(false);
  const [showSourceSelection, setShowSourceSelection] = useState(false);
  const [availableSources, setAvailableSources] = useState<MetadataSource[]>([]);

  const lockableFields = [
    'title',
    'author',
    'isbn',
    'publisher',
    'published',
    'language',
    'identifier',
    'subject',
    'tags',
    'description',
    'subtitle',
    'series',
    'seriesIndex',
    'seriesTotal',
    'coverImageUrl',
  ];

  useEffect(() => {
    if (metadata) {
      setEditedMeta({ ...metadata });
    }
  }, [metadata]);

  useEffect(() => {
    setEditedTags([...tags]);
  }, [tags]);

  useEffect(() => {
    const initialLockedFields: Record<string, boolean> = {};
    lockableFields.forEach((field) => {
      initialLockedFields[field] = false;
    });
    setLockedFields(initialLockedFields);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleFieldChange = (field: string, value: string | undefined) => {
    if (lockedFields[field]) {
      return;
    }

    // Tags live on the book, not in the metadata document; they still edit
    // like Subjects — a separator-split string. Empty segments survive so a
    // just-typed comma is not swallowed by the value round-trip; they are
    // dropped at save time.
    if (field === 'tags') {
      setEditedTags(value ? value.split(/,|;|，|、/).map((tag) => tag.trim()) : []);
      return;
    }

    setEditedMeta((prevMeta) => {
      const newMeta = { ...prevMeta } as { [key: string]: unknown };
      switch (field) {
        case 'subject':
          newMeta['subject'] = value ? value.split(/,|;|，|、/).map((s) => s.trim()) : [];
          break;
        // Number inputs still hand over strings; stored as-is they persist and
        // sync as "2", and every numeric consumer (formatSeries, the reader's
        // data-book-series-index) drops the index.
        case 'seriesIndex':
        case 'seriesTotal': {
          const parsed = value ? parseFloat(value) : Number.NaN;
          newMeta[field] = Number.isFinite(parsed) ? parsed : undefined;
          break;
        }
        default:
          newMeta[field] = value;
      }
      return newMeta as BookMetadata;
    });

    if (value !== undefined) {
      handleFieldValidation(field, value);
    }

    if (fieldSources[field]) {
      setFieldSources((prevSources) => {
        const newSources = { ...prevSources };
        delete newSources[field];
        return newSources;
      });
    }
  };

  /** Put back the value an earlier edit replaced. */
  const handleFieldReset = (field: string) => {
    // A saved field with no edit recorded still has its source's value.
    const source: Record<string, unknown> = { ...metadata, ...metadata?.original };
    const fields = (field === 'series' ? SERIES_FIELDS : [field]).filter(
      (key) => !lockedFields[key],
    );
    // Saving forgets an edit whose value changes back. One that already has its
    // source's value doesn't change, so it is forgotten here.
    const saved: Record<string, unknown> = { ...metadata };
    const caughtUp = fields.filter((key) => isSame(key, saved[key], source[key]));
    setEditedMeta(({ original, ...prevMeta }) => ({
      ...prevMeta,
      ...Object.fromEntries(fields.map((key) => [key, source[key] ?? undefined])),
      original: Object.fromEntries(
        Object.entries(original ?? {}).filter(([key]) => !caughtUp.includes(key)),
      ),
    }));
    const without = (values: Record<string, string>) =>
      Object.fromEntries(Object.entries(values).filter(([key]) => !fields.includes(key)));
    setFieldErrors(without);
    setFieldSources(without);
  };

  const handleFieldValidation = (field: string, value: string) => {
    if (lockedFields[field]) {
      return true;
    }

    let validationResult: ValidationResult<unknown>;
    switch (field) {
      case 'title':
      case 'author':
        if (!value.trim()) {
          console.warn(`Field ${field} cannot be empty`);
          setFieldErrors((prev) => ({ ...prev, [field]: 'This field is required' }));
          return false;
        }
        break;

      case 'published':
        if (value.trim()) {
          validationResult = validateAndNormalizeDate(value);
          if (!validationResult.isValid) {
            console.warn(`Invalid date for field ${field}:`, validationResult.error);
            setFieldErrors((prev) => ({ ...prev, [field]: validationResult.error || '' }));
            return false;
          }
        }
        break;

      case 'language':
        if (value.trim()) {
          validationResult = validateAndNormalizeLanguage(value);
          if (!validationResult.isValid) {
            console.warn(`Invalid language for field ${field}:`, validationResult.error);
            setFieldErrors((prev) => ({ ...prev, [field]: validationResult.error || '' }));
            return false;
          }
        }
        break;

      case 'subject':
        if (value.trim()) {
          validationResult = validateAndNormalizeSubjects(value);
          if (!validationResult.isValid) {
            console.warn(`Invalid subjects for field ${field}:`, validationResult.error);
            setFieldErrors((prev) => ({ ...prev, [field]: validationResult.error || '' }));
            return false;
          }
        }
        break;

      case 'isbn':
        if (value.trim()) {
          validationResult = validateISBN(value);
          if (!validationResult.isValid) {
            console.warn(`Invalid ISBN for field ${field}:`, validationResult.error);
            setFieldErrors((prev) => ({ ...prev, [field]: validationResult.error || '' }));
            return false;
          }
        }
        break;
    }

    setFieldErrors((prev) => {
      const newErrors = { ...prev };
      delete newErrors[field];
      return newErrors;
    });

    return true;
  };

  const handleToggleFieldLock = (field: string) => {
    setLockedFields((prev) => ({
      ...prev,
      [field]: !prev[field],
    }));
  };

  const handleLockAll = () => {
    const allLocked: Record<string, boolean> = {};
    lockableFields.forEach((field) => {
      allLocked[field] = true;
    });
    setLockedFields(allLocked);
  };

  const handleUnlockAll = () => {
    const allUnlocked: Record<string, boolean> = {};
    lockableFields.forEach((field) => {
      allUnlocked[field] = false;
    });
    setLockedFields(allUnlocked);
  };

  const handleAutoRetrieve = async () => {
    setSearchLoading(true);
    try {
      const isbnValidation = validateISBN(editedMeta.isbn || '');
      const results = await searchMetadata({
        title: formatTitle(editedMeta.title),
        author: formatAuthors(editedMeta.author),
        isbn: isbnValidation.isValid ? editedMeta.isbn : undefined,
        language: getPrimaryLanguage(editedMeta.language),
      });
      const metadataSources = results.map((result) => ({
        sourceName: result.providerName,
        sourceLabel: result.providerLabel,
        confidence: result.confidence,
        data: result.metadata as BookMetadata,
      }));
      setAvailableSources(metadataSources);
      setShowSourceSelection(true);
    } catch (error) {
      console.error('Failed to retrieve metadata:', error);
      // The search runs on Readest's server, for signed-in accounts only.
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message:
          error instanceof Error && error.message === 'Not authenticated'
            ? _('Please log in to continue')
            : _('Failed to retrieve metadata'),
      });
    } finally {
      setSearchLoading(false);
    }
  };

  const handleSourceSelection = (selectedSource: MetadataSource) => {
    const newMeta = { ...editedMeta } as { [key: string]: unknown };
    const newSources = { ...fieldSources };

    Object.entries(selectedSource.data).forEach(([key, value]) => {
      if (lockedFields[key] || !value) {
        return;
      }
      switch (key) {
        case 'identifier': {
          const candidate = String(value);
          const isbnValidation = validateISBN(candidate);
          if (!lockedFields['isbn'] && isbnValidation.isValid) {
            newMeta['isbn'] = candidate;
            newSources['isbn'] = `${selectedSource.sourceName}-${selectedSource.confidence}`;
          } else {
            newMeta[key] = value;
            newSources[key] = `${selectedSource.sourceName}-${selectedSource.confidence}`;
          }
          return;
        }
        default:
          newMeta[key] = value;
      }
      newSources[key] = `${selectedSource.sourceName}-${selectedSource.confidence}`;
    });

    setEditedMeta(newMeta as BookMetadata);
    setFieldSources(newSources);
    setShowSourceSelection(false);
  };

  const handleCloseSourceSelection = () => {
    setShowSourceSelection(false);
  };

  const resetToOriginal = () => {
    if (metadata) {
      setEditedMeta({ ...metadata });
    }
    setEditedTags([...tags]);
    setFieldSources({});
    setFieldErrors({});
    setShowSourceSelection(false);
    handleUnlockAll();
  };

  return {
    editedMeta,
    editedTags,
    fieldSources,
    lockedFields,
    fieldErrors,
    searchLoading,
    showSourceSelection,
    availableSources,
    handleFieldChange,
    handleFieldReset,
    handleFieldValidation,
    handleToggleFieldLock,
    handleLockAll,
    handleUnlockAll,
    handleAutoRetrieve,
    handleSourceSelection,
    handleCloseSourceSelection,
    resetToOriginal,
  };
};
