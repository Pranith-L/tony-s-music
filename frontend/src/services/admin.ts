import { supabase } from '../lib/supabase.js';
import type { Album, Booking, Track, Video } from '../types/index.js';

export async function requireAdmin() {
  const { data, error } = await supabase.rpc('is_admin');
  if (error) throw new Error(`Unable to verify administrator access. ${error.message}`);
  if (data !== true) throw new Error('Administrator privileges required. Please sign in again.');
}

// Read every page so catalog management and revenue totals include older records.
async function readAll<T>(table: string, columns = '*'): Promise<T[]> {
  const rows: T[] = [];
  const pageSize = 500;
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase.from(table).select(columns)
      .order('id').range(offset, offset + pageSize - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data as unknown as T[]));
    if (data.length < pageSize) return rows;
  }
}

type CatalogRecord = Track | Album | Video;
type CatalogTable = 'Track' | 'Album' | 'Video';
const writableFields: Record<CatalogTable, string[]> = {
  Track: ['slug', 'titleTelugu', 'titleEnglish', 'albumId', 'duration', 'category', 'isTrack', 'isFeatured', 'isPopular', 'isSubscriberOnly', 'isDownloadable', 'downloadPricePaise', 'rightsConfirmed', 'audioUrl', 'privateStorageKey', 'coverImage', 'lyricsTelugu', 'lyricsEnglish', 'composer', 'lyricist', 'singer', 'releaseYear', 'status', 'orderIndex'],
  Album: ['slug', 'titleTelugu', 'titleEnglish', 'coverImage', 'releaseYear', 'description', 'isFeatured', 'status'],
  Video: ['youtubeId', 'title', 'description', 'thumbnail', 'duration', 'isFeatured', 'orderIndex', 'status'],
};

function catalogData(table: CatalogTable, input: Partial<CatalogRecord>) {
  const source = input as Record<string, unknown>;
  return Object.fromEntries(writableFields[table]
    .filter(field => source[field] !== undefined)
    .map(field => [field, source[field]]));
}

export const adminCatalog = {
  async list<T extends CatalogRecord>(table: CatalogTable): Promise<T[]> {
    await requireAdmin();
    return readAll<T>(table);
  },
  async save<T extends CatalogRecord>(table: CatalogTable, input: Partial<T>, id?: string): Promise<T> {
    await requireAdmin();
    const values = catalogData(table, input);
    const now = new Date().toISOString();
    if (table !== 'Video' && !id && !values.slug) {
      const title = String(values.titleEnglish || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      values.slug = `${title || 'music'}-${crypto.randomUUID().slice(0, 8)}`;
    }
    const query = id
      ? supabase.from(table).update({ ...values, updatedAt: now }).eq('id', id)
      : supabase.from(table).insert({ ...values, id: crypto.randomUUID(), createdAt: now, updatedAt: now });
    const { data, error } = await query.select().single();
    if (error) throw new Error(error.message);
    return data as T;
  },
  async remove(table: CatalogTable, id: string) {
    await requireAdmin();
    const { data, error } = await supabase.from(table).delete().eq('id', id).select('id').single();
    if (error || !data) throw new Error(error?.message || 'Record could not be deleted. Refresh and try again.');
    return { message: 'Deleted successfully' };
  },
};

type PaymentRecord = {
  id: string; status: string; amountPaise: number; gateway?: string;
  gatewayOrderId?: string; gatewayPaymentId?: string; orderId?: string;
  razorpayOrderId?: string; razorpaySubscriptionId?: string; createdAt: string;
};

export const adminData = {
  async getPayments() {
    await requireAdmin();
    const [transactions, purchases, subscriptions] = await Promise.all([
      readAll<PaymentRecord>('PaymentTransaction', '*, user:User(id,name,email,phone), track:Track(id,titleEnglish,titleTelugu,slug)'),
      readAll<PaymentRecord>('Purchase', '*, user:User(id,name,email,phone), track:Track(id,titleEnglish,titleTelugu,slug)'),
      readAll<PaymentRecord>('Subscription', '*, user:User(id,name,email,phone)'),
    ]);
    const paidTransactions = transactions.filter(row => row.status === 'SUCCESS');
    const recordedPaymentIds = new Set(paidTransactions.map(row => row.gatewayPaymentId).filter(Boolean));
    const recordedOrderIds = new Set(paidTransactions.flatMap(row => [row.orderId, row.gatewayOrderId]).filter(Boolean));
    const legacyRecords = [...purchases, ...subscriptions].filter(row =>
      ['SUCCESS', 'ACTIVE'].includes(row.status) &&
      !(row.gatewayPaymentId && recordedPaymentIds.has(row.gatewayPaymentId)) &&
      ![row.gatewayOrderId, row.razorpayOrderId, row.razorpaySubscriptionId].some(id => id && recordedOrderIds.has(id)));
    const successful = [...paidTransactions, ...legacyRecords];
    const totalRevenuePaise = successful.reduce((sum, row) => sum + row.amountPaise, 0);
    const gatewaySummary = (gateway: string) => {
      const matching = successful.filter(row => row.gateway === gateway);
      return { count: matching.length, revenueRupees: matching.reduce((sum, row) => sum + row.amountPaise, 0) / 100 };
    };
    const newestFirst = (a: PaymentRecord, b: PaymentRecord) => b.createdAt.localeCompare(a.createdAt);
    return {
      transactions: transactions.sort(newestFirst), purchases: purchases.sort(newestFirst), subscriptions: subscriptions.sort(newestFirst),
      summary: {
        totalSuccessful: successful.length, totalRevenuePaise, totalRevenueRupees: totalRevenuePaise / 100,
        pendingPayments: [...transactions, ...purchases, ...subscriptions].filter(row => row.status === 'PENDING').length,
        failedPayments: [...transactions, ...purchases, ...subscriptions].filter(row => ['FAILED', 'CANCELLED', 'REJECTED'].includes(row.status)).length,
        byGateway: { cashfree: gatewaySummary('CASHFREE'), instamojo: gatewaySummary('INSTAMOJO') },
      },
    };
  },
  async getStats() {
    await requireAdmin();
    const count = async (table: string, filters: Record<string, string> = {}) => {
      let query = supabase.from(table).select('id', { count: 'exact', head: true });
      for (const [key, value] of Object.entries(filters)) query = query.eq(key, value);
      const { count, error } = await query;
      if (error) throw new Error(error.message);
      return count || 0;
    };
    const [totalPublishedTracks, totalAlbums, totalUsers, newBookings, confirmedBookings, totalVideos, subscriptions, purchases] = await Promise.all([
      count('Track', { status: 'PUBLISHED' }), count('Album', { status: 'PUBLISHED' }), count('User'),
      count('Booking', { status: 'NEW' }), count('Booking', { status: 'CONFIRMED' }), count('Video', { status: 'PUBLISHED' }),
      readAll<{ status: string; currentPeriodEnd: string; amountPaise: number }>('Subscription'),
      readAll<{ status: string; amountPaise: number }>('Purchase'),
    ]);
    const purchasePaise = purchases.filter(row => row.status === 'SUCCESS').reduce((sum, row) => sum + row.amountPaise, 0);
    const subscriptionPaise = subscriptions.filter(row => row.status === 'ACTIVE').reduce((sum, row) => sum + row.amountPaise, 0);
    return {
      totalPublishedTracks, totalAlbums, totalUsers, newBookings, confirmedBookings, totalVideos,
      activeSubscriptions: subscriptions.filter(row => row.status === 'ACTIVE' && new Date(row.currentPeriodEnd) > new Date()).length,
      individualPurchases: purchases.filter(row => row.status === 'SUCCESS').length,
      revenue: { purchasePaise, subscriptionPaise, totalPaise: purchasePaise + subscriptionPaise, totalRupees: (purchasePaise + subscriptionPaise) / 100 },
    };
  },
  async getUsers() {
    await requireAdmin();
    const [users, subscriptions] = await Promise.all([
      readAll<{ id: string; name: string; email: string; phone: string | null; role: string; createdAt: string }>('User', 'id,name,email,phone,role,createdAt'),
      readAll<{ userId: string; status: string; currentPeriodEnd: string }>('Subscription', 'id,userId,status,currentPeriodEnd'),
    ]);
    const activeMembers = new Set(subscriptions.filter(row => row.status === 'ACTIVE' && new Date(row.currentPeriodEnd) > new Date()).map(row => row.userId));
    return users.map(user => ({ ...user, isSubscriberActive: activeMembers.has(user.id) }));
  },
  async getSettings() {
    const { data, error } = await supabase.from('SiteSetting').select('key,value');
    if (error) throw new Error(error.message);
    return Object.fromEntries(data.map(row => [row.key, row.value])) as Record<string, string>;
  },
  async updateSettings(settings: Record<string, string>) {
    await requireAdmin();
    const { error } = await supabase.rpc('admin_save_settings', { p_settings: settings });
    if (error) throw new Error(error.message);
    return { message: 'Settings updated successfully' };
  },
  async reviewPayment(type: 'PURCHASE' | 'SUBSCRIPTION', id: string, approve: boolean) {
    await requireAdmin();
    const { data, error } = await supabase.rpc('admin_review_payment', { p_type: type, p_id: id, p_approve: approve });
    if (error) throw new Error(error.message);
    return data as { success: boolean; message: string };
  },
  async getBookings(params?: { status?: string; search?: string; eventType?: string }) {
    await requireAdmin();
    const rows = await readAll<Booking>('Booking');
    const search = params?.search?.toLowerCase() || '';
    return rows.filter(row => (!params?.status || params.status === 'ALL' || row.status === params.status) &&
      (!params?.eventType || row.eventType === params.eventType) &&
      [row.fullName, row.email, row.city, row.referenceNo].some(value => value.toLowerCase().includes(search)))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },
  async updateBooking(id: string, input: { status?: string; internalNotes?: string }) {
    await requireAdmin();
    const { data, error } = await supabase.from('Booking').update({ ...input, updatedAt: new Date().toISOString() })
      .eq('id', id).select().single();
    if (error) throw new Error(error.message);
    return data as Booking;
  },
  async exportBookings() {
    const rows = await this.getBookings();
    const fields: (keyof Booking)[] = ['referenceNo', 'fullName', 'email', 'phone', 'eventType', 'organization', 'eventDate', 'preferredTime', 'city', 'venue', 'expectedAudience', 'status', 'createdAt'];
    const cell = (value: unknown) => {
      const text = String(value ?? '');
      const safe = /^[\s]*[=+@-]/.test(text) ? `'${text}` : text;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const csv = '\uFEFF' + [fields.map(cell).join(','), ...rows.map(row => fields.map(field => cell(row[field])).join(','))].join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'tony_prakash_bookings.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};
