import { User, Track, Album, Video, Booking, AdminStats, Purchase } from '../types/index.js';
import { MOCK_TRACKS, MOCK_ALBUMS, MOCK_VIDEOS } from './mockData.js';

import { supabase } from '../lib/supabase.js';
import { adminCatalog, adminData } from './admin.js';

const API_BASE = (import.meta as any).env?.VITE_API_URL || '/api';

function getAuthHeaders(): HeadersInit {
  let token: string | null = null;
  try {
    const rawSession = localStorage.getItem('tony_prakash_auth_session');
    if (rawSession) {
      const parsed = JSON.parse(rawSession);
      token = parsed.access_token || parsed.currentSession?.access_token || null;
    }
  } catch {}
  if (!token) {
    token = localStorage.getItem('tony_prakash_token');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || `HTTP error ${res.status}: ${res.statusText}`);
  }
  return res.json();
}

export const api = {
  // Authentication powered by Supabase Auth (14-day persistent sessions)
  auth: {
    async register(data: { name: string; email: string; password: string; phone?: string }) {
      const { data: authData, error } = await supabase.auth.signUp({
        email: data.email.toLowerCase().trim(),
        password: data.password,
        options: {
          data: {
            name: data.name.trim(),
            full_name: data.name.trim(),
            phone: data.phone?.trim() || null,
            role: 'USER',
          },
        },
      });

      if (error) throw new Error(error.message);

      const user: User = {
        id: authData.user?.id || '',
        email: authData.user?.email || data.email,
        name: data.name.trim(),
        phone: data.phone?.trim() || null,
        role: 'USER',
        isSubscriberActive: false,
        activeSubscription: null,
        purchases: [],
      };

      return {
        message: 'Account created successfully',
        user,
        token: authData.session?.access_token || '',
      };
    },

    async login(data: { email: string; password: string }) {
      const { data: authData, error } = await supabase.auth.signInWithPassword({
        email: data.email.toLowerCase().trim(),
        password: data.password,
      });

      if (error) throw new Error(error.message);

      const { data: dbUser } = await supabase
        .from('User')
        .select('id,email,name,phone,role,createdAt,subscriptions:Subscription(*),purchases:Purchase(*)')
        .eq('id', authData.user.id)
        .single();

      const user: User = {
        id: authData.user.id,
        email: authData.user.email || data.email,
        name: dbUser?.name || authData.user.user_metadata?.name || 'Listener',
        phone: dbUser?.phone || null,
        role: (dbUser?.role || 'USER') as any,
        isSubscriberActive: dbUser?.subscriptions?.some(
          (s: any) => s.status === 'ACTIVE' && new Date(s.currentPeriodEnd) > new Date()
        ),
        activeSubscription: dbUser?.subscriptions?.find(
          (s: any) => s.status === 'ACTIVE' && new Date(s.currentPeriodEnd) > new Date()
        ) || null,
        purchases: dbUser?.purchases || [],
      };

      return {
        message: 'Logged in successfully',
        user,
        token: authData.session.access_token,
      };
    },

    async adminLogin(data: { email: string; password: string }) {
      const normalizedEmail = data.email.toLowerCase().trim();
      const { data: authData, error } = await supabase.auth.signInWithPassword({
        email: normalizedEmail,
        password: data.password,
      });

      if (error) throw new Error(error.message);

      const role =
        authData.user.app_metadata?.role;

      const { data: dbUser } = await supabase
        .from('User')
        .select('id,email,name,phone,role,createdAt')
        .eq('id', authData.user.id)
        .single();

      if (role !== 'ADMIN' && dbUser?.role !== 'ADMIN') {
        await supabase.auth.signOut();
        throw new Error('Unauthorized: Administrator privileges required');
      }

      const user: User = {
        id: authData.user.id,
        email: authData.user.email || normalizedEmail,
        name: dbUser?.name || 'Rev. Tony Prakash (Official Admin)',
        role: 'ADMIN',
        isSubscriberActive: true,
      };

      return {
        message: 'Admin access granted',
        user,
        token: authData.session.access_token,
      };
    },

    async getProfile() {
      const { data: sessionData } = await supabase.auth.getSession();
      const session = sessionData.session;
      if (!session) throw new Error('No active session');

      const { data: dbUser, error } = await supabase
        .from('User')
        .select(`
          id, email, name, phone, role, createdAt,
          subscriptions:Subscription(*),
          purchases:Purchase(*, track:Track(id, slug, titleTelugu, titleEnglish, coverImage, duration))
        `)
        .eq('id', session.user.id)
        .single();

      if (error || !dbUser) {
        return {
          user: {
            id: session.user.id,
            email: session.user.email || '',
            name: session.user.user_metadata?.name || 'Listener',
            role: (session.user.app_metadata?.role || 'USER') as any,
            isSubscriberActive: false,
            activeSubscription: null,
            purchases: [],
          },
        };
      }

      const subscriptions = (dbUser as any).subscriptions || [];
      const activeSub = subscriptions.find(
        (s: any) => s.status === 'ACTIVE' && new Date(s.currentPeriodEnd) > new Date()
      );

      return {
        user: {
          id: dbUser.id,
          email: dbUser.email,
          name: dbUser.name || 'Listener',
          phone: dbUser.phone || null,
          role: dbUser.role as any,
          createdAt: dbUser.createdAt,
          isSubscriberActive: Boolean(activeSub),
          activeSubscription: activeSub || null,
          purchases: (dbUser as any).purchases || [],
        },
      };
    },

    async googleLogin() {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: `${window.location.origin}/auth`,
          queryParams: {
            access_type: 'offline',
            prompt: 'consent',
          },
        },
      });
      if (error) throw new Error(error.message);
      return { message: 'Redirecting to Google Sign-In...' };
    },

    async exchangeGoogleCode(code: string, redirectUri?: string) {
      const { data, error } = await supabase.auth.exchangeCodeForSession(code);
      if (error) {
        const res = await fetch(`${API_BASE}/auth/google/callback?code=${encodeURIComponent(code)}`);
        return handleResponse<{ token: string; user: User }>(res);
      }
      return {
        token: data.session?.access_token || '',
        user: data.user as any,
      };
    },

    async resetPassword(email: string) {
      const { error } = await supabase.auth.resetPasswordForEmail(email.toLowerCase().trim(), {
        redirectTo: `${window.location.origin}/auth?mode=reset`,
      });
      if (error) throw new Error(error.message);
      return { message: 'Password reset link sent to your email.' };
    },

    async logout() {
      await supabase.auth.signOut();
      return { message: 'Logged out successfully' };
    },
  },

  // Tracks
  tracks: {
    async getAll(params?: {
      search?: string;
      category?: string;
      featured?: boolean;
      popular?: boolean;
      subscriberOnly?: boolean;
      albumId?: string;
      includeDrafts?: boolean;
    }) {
      // 1. Direct Supabase Query (fastest, zero 404s)
      try {
        if (params?.includeDrafts) return adminCatalog.list<Track>('Track');
        let query = supabase.from('Track').select('*').eq('status', 'PUBLISHED');
        if (params?.category && params.category !== 'ALL') {
          query = query.ilike('category', params.category);
        }
        if (params?.albumId) {
          query = query.eq('albumId', params.albumId);
        }
        if (params?.popular) {
          query = query.eq('isPopular', true);
        }
        if (params?.subscriberOnly) query = query.eq('isSubscriberOnly', true);
        if (params?.featured) {
          query = query.eq('isFeatured', true);
        }
        const { data: dbTracks, error: dbError } = await query.order('orderIndex', { ascending: true }).order('id');
        if (!dbError && dbTracks) {
          let filtered = dbTracks as Track[];
          if (params?.search) {
            const s = params.search.toLowerCase();
            filtered = filtered.filter(
              (t) =>
                t.titleTelugu?.toLowerCase().includes(s) ||
                t.titleEnglish?.toLowerCase().includes(s) ||
                t.composer?.toLowerCase().includes(s)
            );
          }
          return filtered;
        }
      } catch (error) {
        if (params?.includeDrafts) throw error;
      }

      // 2. REST API endpoint fallback if API_BASE is configured
      if (API_BASE && API_BASE !== '/api') {
        try {
          const query = new URLSearchParams();
          if (params?.search) query.set('search', params.search);
          if (params?.category) query.set('category', params.category);
          if (params?.featured) query.set('featured', 'true');
          if (params?.popular) query.set('popular', 'true');
          if (params?.subscriberOnly) query.set('subscriberOnly', 'true');
          if (params?.albumId) query.set('albumId', params.albumId);
          if (params?.includeDrafts) query.set('includeDrafts', 'true');

          const res = await fetch(`${API_BASE}/tracks?${query.toString()}`, {
            headers: getAuthHeaders(),
          });
          if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data) && data.length > 0) {
              return data;
            }
          }
        } catch {}
      }

      // 3. Official Embedded Devotional Catalogue (125 tracks)
      let filtered = [...MOCK_TRACKS];
      if (params?.search) {
        const s = params.search.toLowerCase();
        filtered = filtered.filter(
          (t) =>
            t.titleTelugu.toLowerCase().includes(s) ||
            t.titleEnglish.toLowerCase().includes(s) ||
            t.composer.toLowerCase().includes(s)
        );
      }
      if (params?.category && params.category !== 'ALL') {
        filtered = filtered.filter((t) => t.category.toLowerCase() === params.category?.toLowerCase());
      }
      if (params?.albumId) {
        filtered = filtered.filter((t) => t.albumId === params.albumId);
      }
      if (params?.popular) {
        filtered = filtered.filter((t) => t.isPopular);
      }
      if (params?.featured) {
        filtered = filtered.filter((t) => t.isFeatured);
      }
      return filtered;
    },

    async getBySlug(slug: string) {
      try {
        const { data: track, error } = await supabase
          .from('Track')
          .select('*')
          .eq('slug', slug)
          .eq('status', 'PUBLISHED')
          .maybeSingle();

        if (!error) {
          return { track: track as Track | null, entitlement: { hasAccess: true, hasPurchased: false } };
        }
      } catch {}

      if (API_BASE && API_BASE !== '/api') {
        try {
          const res = await fetch(`${API_BASE}/tracks/${slug}`, {
            headers: getAuthHeaders(),
          });
          if (res.ok) {
            return await res.json();
          }
        } catch {}
      }

      const track = MOCK_TRACKS.find((t) => t.slug === slug) || MOCK_TRACKS[0];
      return { track, entitlement: { hasAccess: true, hasPurchased: false } };
    },

    async create(trackData: Partial<Track>) {
      return adminCatalog.save<Track>('Track', trackData);
    },

    async update(id: string, trackData: Partial<Track>) {
      return adminCatalog.save<Track>('Track', trackData, id);
    },

    async delete(id: string) {
      return adminCatalog.remove('Track', id);
    },
  },

  // Albums
  albums: {
    async getAll() {
      try {
        const { data: dbAlbums, error } = await supabase
          .from('Album')
          .select('*, tracks:Track(*)')
          .eq('status', 'PUBLISHED')
          .eq('tracks.status', 'PUBLISHED')
          .order('releaseYear', { ascending: false });

        if (!error && dbAlbums) {
          return dbAlbums as Album[];
        }
      } catch {}

      if (API_BASE && API_BASE !== '/api') {
        try {
          const res = await fetch(`${API_BASE}/albums`);
          if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data) && data.length > 0) {
              return data;
            }
          }
        } catch {}
      }

      return MOCK_ALBUMS;
    },

    async getBySlug(slug: string) {
      try {
        const { data: dbAlbum, error } = await supabase
          .from('Album')
          .select('*, tracks:Track(*)')
          .eq('slug', slug)
          .eq('status', 'PUBLISHED')
          .eq('tracks.status', 'PUBLISHED')
          .maybeSingle();

        if (!error) {
          return dbAlbum as Album | null;
        }
      } catch {}

      if (API_BASE && API_BASE !== '/api') {
        try {
          const res = await fetch(`${API_BASE}/albums/${slug}`);
          if (res.ok) {
            return await res.json();
          }
        } catch {}
      }

      const album = MOCK_ALBUMS.find((a) => a.slug === slug) || MOCK_ALBUMS[0];
      const tracks = MOCK_TRACKS.filter((t) => t.albumId === album.id);
      return { ...album, tracks };
    },

    async create(albumData: Partial<Album>) {
      return adminCatalog.save<Album>('Album', albumData);
    },

    async update(id: string, albumData: Partial<Album>) {
      return adminCatalog.save<Album>('Album', albumData, id);
    },

    async delete(id: string) {
      return adminCatalog.remove('Album', id);
    },
  },

  // Videos
  videos: {
    async getAll() {
      try {
        const { data: dbVideos, error } = await supabase
          .from('Video')
          .select('*')
          .eq('status', 'PUBLISHED')
          .order('orderIndex', { ascending: true }).order('createdAt', { ascending: false });

        if (!error && dbVideos) {
          return dbVideos as Video[];
        }
      } catch {}

      if (API_BASE && API_BASE !== '/api') {
        try {
          const res = await fetch(`${API_BASE}/videos`);
          if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data) && data.length > 0) {
              return data;
            }
          }
        } catch {}
      }

      return MOCK_VIDEOS;
    },

    async create(videoData: Partial<Video>) {
      return adminCatalog.save<Video>('Video', videoData);
    },

    async update(id: string, videoData: Partial<Video>) {
      return adminCatalog.save<Video>('Video', videoData, id);
    },

    async delete(id: string) {
      return adminCatalog.remove('Video', id);
    },
  },

  // Bookings
  bookings: {
    async submit(data: Partial<Booking>) {
      const res = await fetch(`${API_BASE}/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      return handleResponse<{ message: string; referenceNo: string; booking: any }>(res);
    },

    getAll: adminData.getBookings,
    updateStatus: adminData.updateBooking,
    exportCsv: () => adminData.exportBookings(),
  },

  // Payments & Subscriptions (Cashfree, Instamojo & Unified Gateway)
  payments: {
    async getConfig() {
      const res = await fetch(`${API_BASE}/payments/config`);
      return handleResponse<{
        paymentsPaused: boolean;
        gateways: {
          cashfree: { enabled: boolean; environment: string };
          instamojo: { enabled: boolean; environment: string };
        };
        pricing: {
          vipPassPaise: number;
          vipPassRupees: number;
          trackPaise: number;
          trackRupees: number;
        };
      }>(res);
    },

    async createUnifiedOrder(data: {
      itemType: 'VIP_PASS' | 'TRACK';
      trackId?: string;
      slug?: string;
      gateway: 'CASHFREE' | 'INSTAMOJO';
      customerName?: string;
      customerEmail?: string;
      customerPhone?: string;
    }) {
      const res = await fetch(`${API_BASE}/payments/create-unified-order`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(data),
      });
      return handleResponse<{
        success: boolean;
        gateway: string;
        orderId: string;
        cfOrderId?: string;
        paymentSessionId?: string;
        paymentRequestId?: string;
        paymentUrl?: string;
        rzpOrderId?: string;
        keyId?: string;
        amountRupees: number;
        amountPaise: number;
        itemType: string;
        itemTitle: string;
        itemDescription?: string;
      }>(res);
    },

    async verifyUnifiedPayment(data: {
      orderId: string;
      gateway?: string;
      paymentId?: string;
      paymentRequestId?: string;
    }) {
      try {
        const res = await fetch(`${API_BASE}/payments/verify-unified-payment`, {
          method: 'POST',
          headers: getAuthHeaders(),
          body: JSON.stringify(data),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          return {
            success: false,
            status: 'PENDING',
            orderId: data.orderId,
            itemType: 'VIP_PASS',
            message: errData.message || errData.error || 'Payment verification pending with bank...',
          };
        }
        return await res.json();
      } catch (err: any) {
        return {
          success: false,
          status: 'PENDING',
          orderId: data.orderId,
          itemType: 'VIP_PASS',
          message: err.message || 'Payment verification in progress...',
        };
      }
    },

    async getOrder(orderId: string) {
      const res = await fetch(`${API_BASE}/payments/order/${encodeURIComponent(orderId)}`, { headers: getAuthHeaders() });
      return handleResponse<{
        orderId: string;
        gateway: string;
        itemType: string;
        amountPaise: number;
        amountRupees: number;
        status: string;
        customerName?: string;
        customerEmail?: string;
        track?: any;
        createdAt: string;
      }>(res);
    },

    async createOrder(trackId?: string, slug?: string, amount?: number) {
      const res = await fetch(`${API_BASE}/create-order`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ trackId, slug, amount }),
      });
      return handleResponse<{
        order_id: string;
        orderId: string;
        amount: number;
        currency: string;
        keyId: string;
        trackTitle?: string;
        isTestMode: boolean;
      }>(res);
    },

    async verifyOrder(data: {
      razorpay_order_id: string;
      razorpay_payment_id: string;
      razorpay_signature?: string;
      isTestConfirm?: boolean;
    }) {
      const res = await fetch(`${API_BASE}/verify-order`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(data),
      });
      return handleResponse<{ success: boolean; message: string; track: any }>(res);
    },

    async createSubscription() {
      const res = await fetch(`${API_BASE}/create-subscription`, {
        method: 'POST',
        headers: getAuthHeaders(),
      });
      return handleResponse<{
        order_id: string;
        orderId: string;
        subscriptionId: string;
        amount: number;
        planName: string;
        currency: string;
        keyId: string;
        isTestMode: boolean;
      }>(res);
    },

    async verifySubscription(data: {
      subscriptionId?: string;
      paymentId?: string;
      razorpay_order_id?: string;
      razorpay_payment_id?: string;
      razorpay_signature?: string;
    }) {
      const res = await fetch(`${API_BASE}/verify-subscription`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(data),
      });
      return handleResponse<{ success: boolean; message: string; subscription: any }>(res);
    },

    async verifyPayment(data: {
      order_id?: string;
      payment_id?: string;
      signature?: string;
      razorpay_order_id?: string;
      razorpay_payment_id?: string;
      razorpay_signature?: string;
    }) {
      const res = await fetch(`${API_BASE}/verify-payment`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify(data),
      });
      return handleResponse<{
        success: boolean;
        message: string;
        order_id: string;
        payment_id: string;
        status: string;
      }>(res);
    },
  },

  // Downloads
  downloads: {
    async requestToken(trackId: string) {
      const res = await fetch(`${API_BASE}/downloads/${trackId}/request-token`, {
        headers: getAuthHeaders(),
      });
      return handleResponse<{
        downloadUrl: string;
        expiresIn: number;
        trackTitle: string;
      }>(res);
    },
  },

  // Admin operations use the current Supabase session and database permissions.
  admin: {
    getStats: adminData.getStats,
    getUsers: adminData.getUsers,
    getPayments: adminData.getPayments,
    getSettings: adminData.getSettings,
    updateSettings: adminData.updateSettings,
    approvePayment: (data: { type: 'PURCHASE' | 'SUBSCRIPTION'; id: string }) =>
      adminData.reviewPayment(data.type, data.id, true),
    rejectPayment: (data: { type: 'PURCHASE' | 'SUBSCRIPTION'; id: string }) =>
      adminData.reviewPayment(data.type, data.id, false),
  },
};
