import React, { useState } from 'react';
import { adminCatalog } from '../../services/admin.js';
import type { Album, Track, Video } from '../../types/index.js';

type Field = {
  name: string;
  label: string;
  type?: 'text' | 'number' | 'checkbox' | 'textarea' | 'select';
  required?: boolean;
  options?: { value: string; label: string }[];
};
const titles: Field[] = [
  { name: 'titleTelugu', label: 'Telugu title', required: true },
  { name: 'titleEnglish', label: 'English title', required: true },
  { name: 'slug', label: 'Page slug' },
];
const publication: Field = { name: 'status', label: 'Visibility', type: 'select', options: [
  { value: 'DRAFT', label: 'Draft' }, { value: 'PUBLISHED', label: 'Published' }, { value: 'ARCHIVED', label: 'Archived' },
] };

interface Props {
  table: 'Track' | 'Album' | 'Video';
  record?: Track | Album | Video;
  albums: Album[];
  onSaved: () => Promise<void>;
  onCancel: () => void;
}

export function CatalogEditor({ table, record, albums, onSaved, onCancel }: Props) {
  const [values, setValues] = useState<Record<string, unknown>>(() => ({
    titleTelugu: '', titleEnglish: '', title: '', youtubeId: '', slug: '',
    audioUrl: '', coverImage: '', description: '', duration: '5:30',
    category: 'Worship', albumId: '', isFeatured: false, isPopular: false, isTrack: false,
    isSubscriberOnly: false, isDownloadable: true, rightsConfirmed: false,
    downloadPricePaise: 9900, composer: 'Tony Prakash', singer: 'Tony Prakash', lyricist: 'Tony Prakash',
    releaseYear: new Date().getFullYear(), orderIndex: 0, status: 'DRAFT',
    ...record,
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const fields: Field[] = table === 'Track' ? [
    ...titles, { name: 'audioUrl', label: 'Audio URL', required: true },
    { name: 'coverImage', label: 'Cover image URL' },
    { name: 'albumId', label: 'Album', type: 'select', options: [
      { value: '', label: 'Single song' }, ...albums.map(album => ({ value: album.id, label: album.titleEnglish })),
    ] },
    { name: 'category', label: 'Category', type: 'select', options: ['Worship', 'Devotional', 'Praise', 'Gospel', 'Track'].map(value => ({ value, label: value })) },
    { name: 'duration', label: 'Duration', required: true },
    { name: 'releaseYear', label: 'Release year', type: 'number' },
    { name: 'orderIndex', label: 'Display order', type: 'number' },
    { name: 'downloadPricePaise', label: 'Download price in paise', type: 'number' },
    { name: 'composer', label: 'Composer' }, { name: 'lyricist', label: 'Lyricist' }, { name: 'singer', label: 'Singer' },
    { name: 'lyricsTelugu', label: 'Telugu lyrics', type: 'textarea' },
    { name: 'lyricsEnglish', label: 'English lyrics', type: 'textarea' },
    publication,
    { name: 'isTrack', label: 'Studio backing track', type: 'checkbox' },
    { name: 'isFeatured', label: 'Featured', type: 'checkbox' },
    { name: 'isPopular', label: 'Popular', type: 'checkbox' },
    { name: 'isSubscriberOnly', label: 'Subscriber exclusive', type: 'checkbox' },
    { name: 'isDownloadable', label: 'Allow downloads', type: 'checkbox' },
    { name: 'rightsConfirmed', label: 'Distribution rights confirmed', type: 'checkbox' },
  ] : table === 'Album' ? [
    ...titles, { name: 'coverImage', label: 'Cover image URL', required: true },
    { name: 'releaseYear', label: 'Release year', type: 'number' },
    { name: 'description', label: 'Description', type: 'textarea' }, publication,
    { name: 'isFeatured', label: 'Featured', type: 'checkbox' },
  ] : [
    { name: 'title', label: 'Video title', required: true },
    { name: 'youtubeId', label: 'YouTube video ID or URL', required: true },
    { name: 'thumbnail', label: 'Thumbnail URL' },
    { name: 'duration', label: 'Duration' },
    { name: 'orderIndex', label: 'Display order', type: 'number' },
    { name: 'description', label: 'Description', type: 'textarea' },
    { name: 'status', label: 'Visibility', type: 'select', options: [
      { value: 'PUBLISHED', label: 'Published' }, { value: 'UNLISTED', label: 'Unlisted' }, { value: 'DRAFT', label: 'Draft' },
    ] },
    { name: 'isFeatured', label: 'Featured', type: 'checkbox' },
  ];

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const input: Record<string, unknown> = {};
      for (const field of fields) {
        const value = values[field.name];
        input[field.name] = typeof value === 'string' ? value.trim() : value;
        if (field.required && !input[field.name]) throw new Error(`${field.label} is required.`);
        if (field.type === 'number' && (!Number.isInteger(value) || Number(value) < 0)) {
          throw new Error(`${field.label} must be a non-negative whole number.`);
        }
      }
      for (const name of ['audioUrl', 'coverImage', 'thumbnail']) {
        if (input[name] && !/^(https?:\/\/|\/(?!\/))/.test(String(input[name]))) {
          throw new Error('Media URLs must use HTTPS, HTTP, or a path on this website.');
        }
      }
      if (table === 'Track') input.albumId = input.albumId || null;
      if (!input.slug) delete input.slug;
      if (table === 'Video') {
        let youtubeId = String(input.youtubeId);
        if (/^https?:\/\//.test(youtubeId)) {
          const url = new URL(youtubeId);
          if (!['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'www.youtu.be'].includes(url.hostname)) {
            throw new Error('Enter a YouTube video URL or its 11-character ID.');
          }
          youtubeId = url.searchParams.get('v') || url.pathname.split('/').filter(Boolean).pop() || '';
        }
        if (!/^[A-Za-z0-9_-]{11}$/.test(youtubeId)) throw new Error('Enter a valid 11-character YouTube video ID.');
        input.youtubeId = youtubeId;
        input.thumbnail = input.thumbnail || `https://img.youtube.com/vi/${youtubeId}/hqdefault.jpg`;
      }
      await adminCatalog.save(table, input, record?.id);
      await onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const inputClass = 'w-full rounded-xl border border-[#E5E5EA] dark:border-[#27272A] bg-white dark:bg-[#202023] p-3 text-sm';
  return (
    <form onSubmit={save} className="rounded-2xl bg-white dark:bg-[#18181B] p-6 border border-[#E5E5EA] dark:border-[#27272A] space-y-4">
      <h3 className="font-bold">{record ? 'Edit' : 'Add'} {table.toLowerCase()}</h3>
      {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
      <fieldset disabled={saving} className="grid grid-cols-1 sm:grid-cols-2 gap-4 disabled:opacity-60">
        {fields.map(field => (
          <label key={field.name} className="block text-sm space-y-1">
            <span>{field.label}{field.required ? ' *' : ''}</span>
            {field.type === 'checkbox' ? (
              <input className="ml-2 accent-[#FA243C]" type="checkbox" checked={Boolean(values[field.name])}
                onChange={event => setValues({ ...values, [field.name]: event.target.checked })} />
            ) : field.type === 'select' ? (
              <select className={inputClass} value={String(values[field.name] ?? '')}
                onChange={event => setValues({ ...values, [field.name]: event.target.value })}>
                {field.options?.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            ) : field.type === 'textarea' ? (
              <textarea className={inputClass} rows={4} value={String(values[field.name] ?? '')}
                onChange={event => setValues({ ...values, [field.name]: event.target.value })} />
            ) : (
              <input className={inputClass} type={field.type || 'text'} required={field.required}
                min={field.type === 'number' ? 0 : undefined} step={field.type === 'number' ? 1 : undefined}
                value={String(values[field.name] ?? '')}
                onChange={event => setValues({ ...values, [field.name]: field.type === 'number' ? event.target.valueAsNumber : event.target.value })} />
            )}
          </label>
        ))}
      </fieldset>
      <div className="flex gap-3">
        <button type="submit" disabled={saving} className="rounded-full bg-[#FA243C] px-5 py-2 text-white font-semibold disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
        <button type="button" disabled={saving} onClick={onCancel} className="rounded-full border px-5 py-2 disabled:opacity-50">Cancel</button>
      </div>
    </form>
  );
}
