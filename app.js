// ══════════════════════════════════════════════════════════════
// KISHINDO CONSERVATION RESERVE — APPLICATION ENGINE
// Multi-step guest experience, Supabase sync & lodge ops
// ══════════════════════════════════════════════════════════════

(function() {
  'use strict';

  const {evaluateSuiteCompletion, allocatedGuestCount, normalizeFlightTime, suiteCapacity, guestType, suiteOccupancy, occupancyLabel, bedLabel} = window.KishindoCompletion;

  // ── 1. Brand & Room Specifications (from 2026-2027 Rate Card) ──
  const SUITE_SPECS = {
    'Tibo': {
      title: 'Tibo (Suite 1)',
      occupancy: 4,
      highlights: 'Wrap-around sun deck, daybed & private lounge',
      amenities: ['En-suite bath & shower', 'Fireplace & gas heater', 'Air cooler', 'Tea & coffee facilities', 'Wi-Fi', 'Hair dryer', 'Digital safe'],
      description: 'Features a panoramic wrap-around sun deck, outdoor daybed, and private lounge offering uninterrupted views of the Free State Karoo wilderness.'
    },
    'Ussuri': {
      title: 'Ussuri (Suite 2)',
      occupancy: 4,
      highlights: 'Canyon balcony, outdoor & indoor shower, daybed lounge',
      amenities: ['Outdoor & indoor shower', 'En-suite bath', 'Fireplace & gas heater', 'Air cooler', 'Wi-Fi & safe', 'Interleading door to Zaria'],
      description: 'Perched over the canyon rim with a dramatic overhanging balcony, outdoor stone shower, daybed lounge, and optional interleading door to Zaria.'
    },

    'Zaria': {
      title: 'Zaria (Suite 3)',
      occupancy: 2,
      highlights: 'Private rockery, canyon overhang, outdoor & indoor shower',
      amenities: ['Private rockery', 'Outdoor & indoor shower', 'En-suite bath', 'Fireplace & gas heater', 'Air cooler', 'Wi-Fi & safe'],
      description: 'Our most secluded and private suite, nestled alongside a natural Karoo rockery overhang with both indoor and outdoor starlit showers.'
    },
    'Guide': {
      title: "Guide's Room (Suite 4)",
      occupancy: 2,
      highlights: 'Work desk, private patio, dedicated lounge',
      amenities: ['Desk', 'Wi-Fi', 'Coffee maker', 'Mini fridge', 'Private patio'],
      description: 'A quiet suite for the primary guide, with space to review photos and plan routes, plus a private patio for relaxation.'
    }
  };

  function isLocalDevelopment() {
    const hostname = window.location.hostname.toLowerCase();
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]' || hostname.endsWith('.localhost');
  }

  function getBookingPinPrefix(nbid) {
    return String(nbid ?? '').replace(/\D/g, '').slice(0, 4).padStart(4, '0');
  }

  function isValidSuitePin(pin, nbid) {
    return new RegExp(`^${getBookingPinPrefix(nbid)}-\\d{3}$`).test(String(pin || '').trim());
  }

  function normalizedSuitePin(pin) {
    const digits = String(pin || '').replace(/\D/g, '');
    return digits.length === 7 ? `${digits.slice(0, 4)}-${digits.slice(4)}` : '';
  }

  function suitePinInventory(bookings, excludedNbid = null) {
    const taken = new Set();
    for (const booking of bookings) {
      if (excludedNbid !== null && String(booking.nbid) === String(excludedNbid)) continue;
      for (const suite of booking.suites || []) {
        const pin = normalizedSuitePin(suite.pin);
        if (pin) taken.add(pin);
      }
    }
    return taken;
  }

  function generatePin(nbid, taken) {
    if (!(taken instanceof Set)) throw new Error('A PIN inventory is required to allocate a suite PIN.');
    const prefix = getBookingPinPrefix(nbid);
    // Select only from unused values. 000-099 are reserved; the deployment
    // smoke test uses a deliberately non-generated PIN.
    const available = [];
    for (let suffix = 100; suffix <= 999; suffix++) {
      const candidate = `${prefix}-${suffix}`;
      if (!taken.has(candidate)) available.push(candidate);
    }
    if (!available.length) throw new Error('All PINs for this booking prefix are in use. Contact Reservations before adding another suite.');
    const random = crypto.getRandomValues(new Uint32Array(1))[0];
    const pin = available[random % available.length];
    taken.add(pin);
    return pin;
  }

  function allocateSuitePins(nbid, candidates, taken) {
    const names = new Set();
    const result = candidates.map(s => ({...s}));
    // Reserve explicit and retained PINs first; only then allocate missing
    // ones, so a generated PIN can never collide with a later manual PIN.
    for (const suite of result) {
      if (names.has(suite.name.toLowerCase())) throw new Error('A suite may only be allocated once per booking.');
      names.add(suite.name.toLowerCase());
      if (!suite.pin) continue;
      if (!isValidSuitePin(suite.pin, nbid)) throw new Error(`PIN for ${suite.name} must use ${getBookingPinPrefix(nbid)}-### format.`);
      if (taken.has(suite.pin)) throw new Error(`PIN for ${suite.name} is already assigned to another suite. Enter a different PIN or leave it blank to generate one.`);
      taken.add(suite.pin);
    }
    for (const suite of result) if (!suite.pin) suite.pin = generatePin(nbid, taken);
    return result;
  }

  function duplicateSuitePinGroups(bookings) {
    const groups = new Map();
    for (const booking of bookings) for (const suite of booking.suites || []) {
      const pin = normalizedSuitePin(suite.pin);
      if (!pin) continue;
      if (!groups.has(pin)) groups.set(pin, []);
      groups.get(pin).push({nbid: String(booking.nbid), suite: suite.name});
    }
    return [...groups.entries()].filter(([, owners]) => owners.length > 1);
  }

  // ── 2. Data Store (Supabase with LocalStorage Fallback) ──
  const DataStore = {
    isLocalDevelopment,

    isSupabaseConfigured() {
      const cfg = window.KISHINDO_SUPABASE_CONFIG;
      const url = typeof cfg?.url === 'string' ? cfg.url.replace(/\/+$/, '') : '';
      return Boolean(
        /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url)
        && cfg?.anonKey
        && !cfg.anonKey.includes('YOUR_SUPABASE')
      );
    },

    init() {
      if (document.getElementById('authScreen')) {
        this.guestToken = sessionStorage.getItem('kishindo_guest_token');
        this.guestSession = Boolean(this.guestToken);
      }
      if (this.isSupabaseConfigured()) {
        if (!window.supabase?.createClient) {
          throw new Error('Supabase is configured but its SDK failed to load.');
        }
        try {
          this.db = window.supabase.createClient(
            window.KISHINDO_SUPABASE_CONFIG.url.replace(/\/+$/, ''),
            window.KISHINDO_SUPABASE_CONFIG.anonKey,
            { global: { fetch: (input, init) => fetch(input, {...init,cache:'no-store'}) }, auth: { persistSession: Boolean(document.getElementById('staffAuthScreen')), autoRefreshToken: Boolean(document.getElementById('staffAuthScreen')), detectSessionInUrl: Boolean(document.getElementById('staffAuthScreen')) } }
          );
          this.auth = this.db.auth;
          console.log('[Kishindo] Connected to Supabase.');
          return;
        } catch (e) {
          console.error('[Kishindo] Supabase initialization failed:', e);
          throw e;
        }
      }
      if (!this.isLocalDevelopment()) {
        throw new Error('Supabase is not configured for this deployment.');
      }
      this.initLocalDemoData();
    },

    initLocalDemoData() {
      // Live production mode: initialize clean empty storage and never seed sample test bookings
      if (!localStorage.getItem('kishindo_bookings')) {
        localStorage.setItem('kishindo_bookings', JSON.stringify([]));
      }
      if (!localStorage.getItem('kishindo_responses')) {
        localStorage.setItem('kishindo_responses', JSON.stringify({}));
      }
      localStorage.setItem('kishindo_initialized', 'true');
    },

    async guestApiRequest(path, { method = 'GET', body } = {}) {
      if (!this.guestToken) {
        throw new Error('Your guest session has expired. Please enter your PIN again.');
      }
      const headers = { Authorization: `Bearer ${this.guestToken}` };
      const options = { method, headers };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify(body);
      }
      const response = await fetch(path, options);
      const result = await response.json();
      if (!response.ok) {
        const error = new Error(result.error || 'The guest service is temporarily unavailable.');
        error.saved = result.saved === true;
        throw error;
      }
      return result;
    },

    async staffApiRequest(path, { method = 'GET', body } = {}) {
      const controller = new AbortController();
      const retryAdvice=path==='/api/staff/reservations'?'Refresh the reservations dashboard before retrying.':'Refresh the team list before retrying.';
      let timer;
      try {
        const request = (async () => {
          const { data: { session }, error: sessionError } = await this.auth.getSession();
          if (sessionError) throw sessionError;
          if (!session) throw new Error('Your staff session has expired. Please sign in again.');

          const headers = { Authorization: `Bearer ${session.access_token}` };
          const options = { method, headers, signal: controller.signal };
          if (body !== undefined) {
            headers['Content-Type'] = 'application/json';
            options.body = JSON.stringify(body);
          }
          const response = await fetch(path, options);
          let result;
          try { result = await response.json(); }
          catch { throw new Error(`The staff service returned an unexpected response (HTTP ${response.status}). ${retryAdvice}`); }
          if (!response.ok) {
            const error = new Error(result.error || `The staff request failed (HTTP ${response.status}).`);
            error.status = response.status;
            throw error;
          }
          return result;
        })();
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error('The staff service did not respond in time. '+retryAdvice+' The operation may already have been saved.'));
          }, 25000);
        });
        return await Promise.race([request, timeout]);
      } catch (error) {
        if (error?.name === 'AbortError') throw new Error('The staff request timed out. '+retryAdvice+' The operation may already have been saved.');
        if (error instanceof TypeError) throw new Error('Unable to connect to the staff service. Check your connection. '+retryAdvice);
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },

    async getStaffBooking(nbid) {
      if (!this.db) return (await this.getBookings()).find(b=>String(b.nbid)===String(nbid)) || null;
      const row=await this.staffRead(this.db.from('bookings').select('nbid,booking_data').eq('nbid',String(nbid)).maybeSingle());
      return row ? {...row.booking_data,nbid:String(row.nbid),stage:normalizeBookingStage(row.booking_data.stage)} : null;
    },

    async getBookings() {
      if (this.db) {
        const bookings = [];
        for (let offset = 0; ; offset += 500) {
          const { data, error } = await this.db.from('bookings').select('booking_data')
            .order('nbid', { ascending: true }).range(offset, offset + 499);
          if (error) throw error;
          bookings.push(...data.map(row => ({ ...row.booking_data, stage: normalizeBookingStage(row.booking_data.stage) })));
          if (data.length < 500) break;
        }
        return bookings;
      }
      if (!this.isLocalDevelopment()) {
        throw new Error('Bookings are unavailable because Supabase is not configured.');
      }
      return JSON.parse(localStorage.getItem('kishindo_bookings') || '[]').map(booking => ({ ...booking, stage: normalizeBookingStage(booking.stage) }));
    },

    async saveBooking(booking) {
      booking.stage = normalizeBookingStage(booking.stage);
      if (this.db) {
        await this.staffApiRequest('/api/staff/reservations',{method:'POST',body:{action:'save-booking',booking:{...booking,nbid:String(booking.nbid)}}});
        return booking;
      }
      if (!this.isLocalDevelopment()) {
        throw new Error('Booking could not be saved because Supabase is not configured.');
      }
      const all = await this.getBookings();
      const idx = all.findIndex(b => String(b.nbid) === String(booking.nbid));
      if (idx !== -1) all[idx] = booking; else all.push(booking);
      localStorage.setItem('kishindo_bookings', JSON.stringify(all));
      return booking;
    },

    async saveBookings(bookings, progress = () => {}) {
      // One upsert per batch, rather than one network request for every spreadsheet row.
      for (let i = 0; i < bookings.length; i += 40) {
        const batch = bookings.slice(i, i + 40);
        if (this.db) {
          const { error } = await this.db.from('bookings').upsert(
            batch.map(booking => ({ nbid: String(booking.nbid), booking_data: { ...booking, stage: normalizeBookingStage(booking.stage) } })),
            { onConflict: 'nbid' }
          );
          if (error) throw error;
        } else {
          for (const booking of batch) await this.saveBooking(booking);
        }
        progress(i + batch.length, bookings.length);
      }
    },

    async authorizeImport() {
      if (!isStaffAdmin()) throw new Error('NightsBridge imports are restricted to Administrators only.');
      if(this.db) await this.staffApiRequest('/api/staff/reservations');
    },

    async getImportBookings() {
      if (!isStaffAdmin()) throw new Error('NightsBridge imports are restricted to Administrators only.');
      if (!this.db) return this.getBookings();
      this.importBookingVersions = new Map();
      this.importResponseVersions = new Map();
      const bookings = [];
      for (let offset = 0; ; offset += 500) {
        const { data, error } = await this.db.from('bookings')
          .select('nbid,booking_data,updated_at').order('nbid').range(offset, offset + 499);
        if (error) throw error;
        for (const row of data) {
          this.importBookingVersions.set(String(row.nbid), row.updated_at);
          bookings.push(row.booking_data);
        }
        if (data.length < 500) break;
      }
      return bookings;
    },

    async saveImportBookings(bookings, progress = () => {}) {
      if (!isStaffAdmin()) throw new Error('NightsBridge imports are restricted to Administrators only.');
      if (!this.db) return this.saveBookings(bookings, progress);
      const newBookings = bookings.filter(b => !this.importBookingVersions.has(String(b.nbid)));
      const existing = bookings.filter(b => this.importBookingVersions.has(String(b.nbid)));
      let done = 0;
      for (let i = 0; i < newBookings.length; i += 40) {
        const batch = newBookings.slice(i, i + 40);
        const result=await this.staffApiRequest('/api/staff/reservations',{method:'POST',body:{action:'import-insert',bookings:batch}});
        if(result.rows?.length!==batch.length)throw new Error('Could not verify every new booking. Retry the import.');
        for(const row of result.rows)this.importBookingVersions.set(String(row.nbid),row.updated_at);
        done += batch.length;
        progress(done, bookings.length);
      }
      for (const booking of existing) {
        await this.saveImportBooking(booking);
        progress(++done, bookings.length);
      }
    },

    async saveImportBooking(booking) {
      if (!isStaffAdmin()) throw new Error('NightsBridge imports are restricted to Administrators only.');
      if (!this.db) return this.saveBooking(booking);
      const nbid = String(booking.nbid);
      const version = this.importBookingVersions.get(nbid);
      if (!version) throw new Error('Booking changed while importing. Refresh and retry; existing information was not overwritten.');
      const result=await this.staffApiRequest('/api/staff/reservations',{method:'POST',body:{action:'import-booking',booking,version}});
      if(!result.updatedAt)throw new Error('A reservation changed during import. Retry to fill any fields that are still blank.');
      this.importBookingVersions.set(nbid,result.updatedAt);
    },

    async getImportResponse(nbid, suite) {
      if (!isStaffAdmin()) throw new Error('NightsBridge imports are restricted to Administrators only.');
      if (!this.db) return this.getResponse(nbid, suite);
      const key = JSON.stringify([String(nbid), suite]);
      const { data, error } = await this.db.from('responses')
        .select('response_data,status,updated_at').eq('nbid', String(nbid)).eq('suite', suite).maybeSingle();
      if (error) throw error;
      this.importResponseVersions.set(key, data?.updated_at ?? null);
      return data ? { ...data.response_data, Status: data.status } : null;
    },

    async saveImportResponse(nbid, suite, response, isComplete) {
      if (!isStaffAdmin()) throw new Error('NightsBridge imports are restricted to Administrators only.');
      if (!this.db) return this.saveResponse(nbid, suite, response, isComplete);
      const key = JSON.stringify([String(nbid), suite]);
      if (!this.importResponseVersions.has(key)) throw new Error('Missing response version; retry the import.');
      const version = this.importResponseVersions.get(key);
      const result=await this.staffApiRequest('/api/staff/reservations',{method:'POST',body:{action:'import-response',nbid:String(nbid),suite,response,version,isComplete}});
      if(!result.updatedAt)throw new Error('A guest updated their form during import. Retry to fill remaining blank fields.');
      this.importResponseVersions.set(key,result.updatedAt);
    },

    async renameBookingNbid(oldNbid, updatedBooking) {
      updatedBooking.stage = normalizeBookingStage(updatedBooking.stage);
      const oldKey = String(oldNbid);
      const newKey = String(updatedBooking.nbid);

      if (this.db) {
        await this.staffApiRequest('/api/staff/reservations',{method:'POST',body:{action:'save-booking',oldNbid:oldKey,booking:{...updatedBooking,nbid:newKey}}});
        return updatedBooking;
      }
      if (!this.isLocalDevelopment()) {
        throw new Error('Booking could not be renamed because Supabase is not configured.');
      }

      // Migrate localStorage bookings & responses
      const all = JSON.parse(localStorage.getItem('kishindo_bookings') || '[]');
      const filtered = all.filter(b => String(b.nbid) !== oldKey && String(b.nbid) !== newKey);
      filtered.push(updatedBooking);
      localStorage.setItem('kishindo_bookings', JSON.stringify(filtered));

      const responses = JSON.parse(localStorage.getItem('kishindo_responses') || '{}');
      Object.keys(responses).forEach(k => {
        if (k.startsWith(oldKey + '_')) {
          const suitePart = k.slice(oldKey.length + 1);
          responses[`${newKey}_${suitePart}`] = { ...responses[k], nbid: newKey };
          delete responses[k];
        }
      });
      localStorage.setItem('kishindo_responses', JSON.stringify(responses));
      return updatedBooking;
    },

    async getResponse(nbid, suite) {
      const key = `${nbid}_${suite}`;
      if (this.guestSession) {
        const result = await this.guestApiRequest('/api/guest/response');
        return result.response;
      }
      if (this.db) {
        const { data, error } = await this.db
          .from('responses')
          .select('response_data')
          .eq('nbid', String(nbid))
          .eq('suite', suite)
          .maybeSingle();
        if (error) throw error;
        return data?.response_data || null;
      }
      if (!this.isLocalDevelopment()) {
        throw new Error('Guest response is unavailable because Supabase is not configured.');
      }
      const store = JSON.parse(localStorage.getItem('kishindo_responses') || '{}');
      return store[key] || null;
    },

    async getAllResponses() {
      if (this.db) {
        const { data, error } = await this.db
          .from('responses')
          .select('nbid, suite, response_data');
        if (error) throw error;
        return Object.fromEntries(data.map(row => [
          `${row.nbid}_${row.suite}`,
          row.response_data
        ]));
      }
      if (!this.isLocalDevelopment()) {
        throw new Error('Responses are unavailable because Supabase is not configured.');
      }
      return JSON.parse(localStorage.getItem('kishindo_responses') || '{}');
    },

    async getExportSnapshot() {
      if (!this.db) {
        if (!this.isLocalDevelopment()) throw new Error('Export is unavailable because the database is not configured.');
        const bookings = await this.getBookings();
        const responses = await this.getAllResponses();
        return {
          bookings: bookings.map(b => ({nbid: String(b.nbid), booking_data:b, updated_at:b.updatedAt ?? null})),
          responses: Object.entries(responses).map(([key,r]) => {
            const nbid = String(r.nbid ?? key.split('_',1)[0]);
            return {nbid, suite:r.suite ?? key.slice(nbid.length+1), response_data:r, status:r.Status ?? null, updated_at:r.updatedAt ?? null};
          })
        };
      }
      // Read every page, including database-owned status and update timestamps.
      // Each table is fetched once, not once per sheet or per guest.
      const readAll = async (table, columns, order) => {
        const rows = [];
        for (let offset = 0; ; offset += 500) {
          let query = this.db.from(table).select(columns);
          for (const column of order) query = query.order(column, {ascending:true});
          const {data,error} = await query.range(offset,offset+499);
          if (error) throw error;
          rows.push(...data);
          if (data.length < 500) return rows;
        }
      };
      const bookings = await readAll('bookings','nbid,pin_prefix,check_in,booking_data,updated_at',['nbid']);
      const responses = await readAll('responses','nbid,suite,response_data,status,updated_at',['nbid','suite']);
      return {bookings,responses};
    },

    async deleteBooking(nbid) {
      if (this.db) {
        const { error } = await this.db.from('bookings').delete().eq('nbid', String(nbid));
        if (error) throw error;
        return;
      }
      if (!this.isLocalDevelopment()) {
        throw new Error('Booking could not be deleted because Supabase is not configured.');
      }
      const bookings = JSON.parse(localStorage.getItem('kishindo_bookings') || '[]');
      localStorage.setItem('kishindo_bookings', JSON.stringify(bookings.filter(b => String(b.nbid) !== String(nbid))));
      const responses = JSON.parse(localStorage.getItem('kishindo_responses') || '{}');
      Object.keys(responses).forEach(k => { if (k.startsWith(String(nbid) + '_')) delete responses[k]; });
      localStorage.setItem('kishindo_responses', JSON.stringify(responses));
    },

    async countBookingsForClear() {
      if (!this.db) return (await this.getBookings()).length;
      const { count, error } = await this.db.from('bookings').select('nbid', { count: 'exact', head: true });
      if (error) throw error;
      if (!Number.isInteger(count)) throw new Error('Could not verify the number of bookings to clear.');
      return count;
    },

    async clearAllBookings() {
      if (this.db) {
        const role = await this.getUserRole();
        if (role !== 'admin') throw new Error('Administrator access is required.');
        // The database's admin-only DELETE policy also independently authorizes this operation.
        // All valid NBIDs are nonempty. The explicit filter satisfies safe-update protections.
        const { error } = await this.db.from('bookings').delete().neq('nbid', '');
        if (error) throw error;
        const { count, error: countError } = await this.db.from('bookings').select('nbid', { count: 'exact', head: true });
        if (countError) throw countError;
        if (count !== 0) throw new Error(`The database still has ${count ?? 'an unknown number of'} reservation(s). No success confirmation was given.`);
        return;
      }
      if (!this.isLocalDevelopment()) {
        throw new Error('Bookings could not be cleared because Supabase is not configured.');
      }
      localStorage.setItem('kishindo_bookings', JSON.stringify([]));
      localStorage.setItem('kishindo_responses', JSON.stringify({}));
      localStorage.setItem('kishindo_initialized', 'true');
    },

    async saveResponse(nbid, suite, data, isComplete = false, {submitted = false} = {}) {
      const key = `${nbid}_${suite}`;
      const record = {
        ...data,
        nbid,
        suite,
        Status: isComplete ? 'Complete' : (data.Status || 'Partial'),
        updatedAt: new Date().toISOString()
      };
      if (this.guestSession) {
        const result = await this.guestApiRequest('/api/guest/response', {
          method: 'POST',
          body: {
            response: data,
            isComplete,
            submitted
          }
        });
        return {
          ...data,
          nbid,
          suite,
          Status: result.completion?.status || 'Partial',
          completion:result.completion,
          notificationWarning:result.notificationWarning,
          updatedAt: result.updatedAt
        };
      }
      if (this.db) {
        const { data: updatedAt, error } = await this.db.rpc('save_staff_response', {
          p_nbid: String(nbid),
          p_suite: suite,
          p_response: data,
          p_is_complete: isComplete
        });
        if (error) throw error;
        return { ...record, updatedAt };
      }
      if (!this.isLocalDevelopment()) {
        throw new Error('Guest response could not be saved because Supabase is not configured.');
      }
      const bookings = await this.getBookings();
      const b = bookings.find(item => String(item.nbid) === String(nbid));
      const completion = evaluateSuiteCompletion(b,b?.suites?.find(s=>s.name===suite),data);
      record.Status = completion.status;
      const store = JSON.parse(localStorage.getItem('kishindo_responses') || '{}');
      store[key] = record;
      localStorage.setItem('kishindo_responses', JSON.stringify(store));

      // Also update suite status on booking
      if (b && b.suites) {
        const s = b.suites.find(suiteItem => suiteItem.name === suite);
        if (s) {
          s.status = completion.status;
          await this.saveBooking(b);
        }
      }
      return record;
    },

    async staffRead(query) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const { data, error } = await query.abortSignal(controller.signal);
        if (controller.signal.aborted) throw new Error('The team database did not respond in time. Please try again.');
        if (error) throw error;
        return data;
      } finally {
        clearTimeout(timer);
      }
    },

    async getStaffUsers() {
      if (this.db) {
        return this.staffRead(this.db
          .from('staff_users')
          .select('id, email, name, role, created_by, created_at')
          .order('email'));
      }
      if (!this.isLocalDevelopment()) return [];

      const raw = localStorage.getItem('kishindo_staff_users');
      if (raw) {
        try { return JSON.parse(raw); } catch(e){}
      }
      // Local developers can explicitly configure test users; no credentials are embedded in the app.
      const configured = Array.isArray(window.KISHINDO_LOCAL_DEMO_USERS) ? window.KISHINDO_LOCAL_DEMO_USERS : [];
      return configured.filter(user => user.email && user.password && ['admin', 'anchor'].includes(user.role));
    },

    async saveStaffUser(user) {
      const email = user.email.toLowerCase();
      const { password, ...staffRecord } = user;
      const record = { ...staffRecord, email, updatedAt: new Date().toISOString() };
      if (this.db) {
        const result = await this.staffApiRequest('/api/staff/users', {
          method: 'POST',
          body: { ...record, password }
        });
        if (!result.staffUser?.id || result.staffUser.email?.toLowerCase() !== email || result.staffUser.role !== user.role) {
          throw new Error('The server did not confirm that the team member and role were saved. Refresh the team list before retrying.');
        }
        return result.staffUser;
      }
      if (!this.isLocalDevelopment()) {
        throw new Error('Staff account could not be saved because Supabase is not configured.');
      }
      const all = await this.getStaffUsers();
      const idx = all.findIndex(u => u.email.toLowerCase() === email);
      const localRecord = this.isLocalDevelopment() && password ? { ...record, password } : record;
      if (idx !== -1) all[idx] = localRecord; else all.push(localRecord);
      localStorage.setItem('kishindo_staff_users', JSON.stringify(all));
      return record;
    },

    async deleteStaffUser(email) {
      const normalized = email.toLowerCase();
      if (this.db) {
        await this.staffApiRequest(`/api/staff/users?email=${encodeURIComponent(normalized)}`, {
          method: 'DELETE'
        });
        return;
      }
      if (!this.isLocalDevelopment()) {
        throw new Error('Staff account could not be deleted because Supabase is not configured.');
      }
      const all = await this.getStaffUsers();
      const filtered = all.filter(u => u.email.toLowerCase() !== normalized);
      localStorage.setItem('kishindo_staff_users', JSON.stringify(filtered));
    },

    async getStaffUser(email) {
      const normalized = email.toLowerCase();
      if (this.db) {
        return this.staffRead(this.db
          .from('staff_users')
          .select('id, email, name, role, created_by, created_at')
          .eq('email', normalized)
          .maybeSingle());
      }
      const all = await this.getStaffUsers();
      return all.find(u => u.email.toLowerCase() === normalized) || null;
    },

    async getUserRole() {
      return window.KishindoApp.currentStaffRole || 'anchor';
    }
  };

  // ── 3. App State ──
  const State = {
    currentScreen: 'authScreen',
    authRole: 'guest',
    activeSession: null,      // { nbid, suite, booking, bedConfig }
    currentSectionIndex: 0,
    visibleSections: [],
    formData: {},
    staffBookings: [],
    selectedBookingNBID: null
  };

  // ── 4. UI Navigation & Screens ──
  function showScreen(screenId) {
    document.querySelectorAll('.screen').forEach(s => {
      s.classList.remove('active');
      s.style.display = 'none';
    });
    const target = document.getElementById(screenId);
    if (target) {
      target.classList.add('active');
      target.style.display = 'block';
      window.scrollTo(0, 0);
    }
    State.currentScreen = screenId;
  }

  // ── 5. PIN Authentication ──
  async function handleGuestLogin() {
    const bookingId = document.getElementById('guestPinBookingId')?.value.trim() || '';
    const pinCode = document.getElementById('guestPinCode')?.value.trim() || '';
    const pin = pinCode ? `${bookingId}-${pinCode}` : bookingId;
    const errorEl = document.getElementById('guestPinError');
    errorEl.style.display = 'none';

    if (!/^\d{4}-\d{3}$/.test(pin)) {
      showError(errorEl, 'Enter your suite PIN as 4 booking-ID digits, a hyphen, and 3 digits (for example, 1234-567).');
      return;
    }

    let found = null;
    clearGuestAutosaveTimer();
    State.guestAutosaveAgain=false;
    State.guestDraftVersion=0;
    DataStore.guestSession = false;
    DataStore.guestToken = null;
    State.activeSession = null;
    State.formData = {};
    State.showMissingFields=false;
    const missingPanel=document.getElementById('completionMissingPanel');
    if(missingPanel){missingPanel.hidden=true;missingPanel.textContent='';}
    resetGuestFormFields();
    sessionStorage.removeItem('kishindo_guest_token');
    try {
      if (!DataStore.isLocalDevelopment()) {
        const response = await fetch('/api/guest/verify-pin', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin })
        });
        const session = await response.json();
        if (!response.ok) {
          throw new Error(session.error || 'Guest sign-in failed. Please try again.');
        }
        DataStore.guestToken = session.guestToken;
        DataStore.guestSession = true;
        sessionStorage.setItem('kishindo_guest_token', DataStore.guestToken);
        found = {
          booking: session.booking,
          suite: session.suite,
          bedConfig: session.bedConfig,
          nbid: session.nbid
        };
      } else if (DataStore.isLocalDevelopment()) {
        const bookings = await DataStore.getBookings();
        for (const booking of bookings) {
          for (const suite of booking.suites || []) {
            if (normalizedSuitePin(suite.pin) === pin && getBookingPinPrefix(booking.nbid) === pin.slice(0,4)) {
              if (found) throw new Error('Invalid PIN. Contact Reservations for your suite-specific PIN.');
              found = { booking, suite:suite.name, bedConfig:suite.bedConfig, nbid:booking.nbid };
            }
          }
        }
      } else {
        throw new Error('Guest sign-in is unavailable until Supabase is configured.');
      }
    } catch (error) {
      console.error('[Kishindo] Guest sign-in failed:', error);
      DataStore.guestToken = null;
      DataStore.guestSession = false;
      sessionStorage.removeItem('kishindo_guest_token');
      showError(errorEl, error.message || 'Guest sign-in failed. Please try again or contact Reservations.');
      return;
    }

    if (!found) {
      showError(errorEl, 'Invalid PIN. Please check your welcome email or contact Reservations.');
      return;
    }

    // Success
    State.activeSession = found;
    resetGuestFormFields();
    let existing;
    try {
      existing = await DataStore.getResponse(found.nbid, found.suite);
    } catch (error) {
      console.error('[Kishindo] Guest response could not be loaded:', error);
      DataStore.guestSession = false;
      DataStore.guestToken = null;
      sessionStorage.removeItem('kishindo_guest_token');
      State.activeSession = null;
      showError(errorEl, 'Your form could not be loaded securely. Please try again or contact Reservations.');
      return;
    }
    const bookedSuite = found.booking.suites?.find(s=>s.name===found.suite);
    const completion = evaluateSuiteCompletion(found.booking,bookedSuite,existing);
    State.formData = existing ? {...existing,Status:completion.status} : {
      CheckInDate: found.booking.checkIn,
      CheckOutDate: found.booking.checkOut,
      RoomConfiguration: found.bedConfig || 'King Bed',
      Status: 'Pending'
    };
    State.formData.ArrivalDetails = travelInformation(State.formData, "arrival");
    State.formData.DepartureDetails = travelInformation(State.formData, "departure");
    delete State.formData.FlightInDetails;
    delete State.formData.FlightOutDetails;
    const suiteGuestCount = getSuiteGuestCount(found.booking, found.suite);
    const savedGuestCount = [1, 2, 3, 4].reduce(
      (count, guestNum) => State.formData[`Guest${guestNum}FullName`] || State.formData[`HasGuest${guestNum}`] === 'Yes' ? guestNum : count,
      1
    );
    const activeGuestCount = Math.min(suiteCapacity(found.suite), Math.max(suiteGuestCount, savedGuestCount));
    for(let i=1;i<=activeGuestCount;i++){const type=guestType(State.formData[`Guest${i}Type`]);if(type)State.formData[`Guest${i}Type`]=type;}
    let previousGuestEnabled = true;
    for (let guestNum = 2; guestNum <= Math.min(4, activeGuestCount); guestNum++) {
      const field = `HasGuest${guestNum}`;
      const hasGuestData = Boolean(State.formData[`Guest${guestNum}FullName`]);
      const shouldEnable = previousGuestEnabled && (
        hasGuestData || State.formData[field] === 'Yes' ||
        (State.formData[field] !== 'No' && guestNum <= activeGuestCount)
      );
      State.formData[field] = shouldEnable ? 'Yes' : 'No';
      previousGuestEnabled = shouldEnable;
    }
    for (let guestNum = Math.min(4, activeGuestCount) + 1; guestNum <= 4; guestNum++) {
      if (!State.formData[`HasGuest${guestNum}`]) State.formData[`HasGuest${guestNum}`] = 'No';
    }

    renderGuestWelcome(found);
    showScreen('guestWelcomeScreen');
    const logoutBtn = document.getElementById('headerLogoutBtn');
    if (logoutBtn) logoutBtn.style.display = 'inline-block';
  }

  async function handleStaffLogin() {
    const pin = getPinValue('staffPinInputs');
    const errorEl = document.getElementById('staffPinError');
    errorEl.style.display = 'none';

    if (!DataStore.isLocalDevelopment()) {
      showError(errorEl, 'Staff PIN sign-in is disabled. Use your Supabase staff account.');
      return;
    }

    const savedStaffPin = localStorage.getItem('kishindo_staff_pin');
    if (savedStaffPin && pin === savedStaffPin) {
      await loadStaffDashboard();
      showScreen('staffDashboardScreen');
      const logoutBtn = document.getElementById('headerLogoutBtn');
      if (logoutBtn) logoutBtn.style.display = 'inline-block';
    } else {
      showError(errorEl, 'Incorrect Lodge Anchor PIN or local demo PIN not configured.');
    }
  }

  function getPinValue(containerId) {
    const pinInput = document.querySelector(`#${containerId} input.pin-password`);
    if (pinInput) return pinInput.value.trim();
    const boxes = document.querySelectorAll(`#${containerId} .pin-box`);
    return Array.from(boxes).map(b => b.value.trim()).join('');
  }

  function formatGuestPinInput(input, maxLength, nextInputId) {
    input.value = String(input.value || '').replace(/\D/g, '').slice(0, maxLength);
    if (nextInputId && input.value.length === maxLength) {
      document.getElementById(nextInputId)?.focus();
    }
  }

  function getSuiteGuestCount(booking, suiteName) {
    return allocatedGuestCount(booking,booking.suites?.find(s=>s.name===suiteName));
  }

  function showError(el, msg) {
    el.textContent = msg;
    el.style.display = 'block';
  }

  // ── 6. Guest Welcome Screen ──
  function renderGuestWelcome(session) {
    const { suite, booking } = session;
    const specs = SUITE_SPECS[suite] || { title: suite, description: '', amenities: [] };

    document.getElementById('welcomeSuiteTitle').textContent = specs.title;
    document.getElementById('welcomeSuiteDesc').textContent = specs.description;
    document.getElementById('welcomeCheckIn').textContent = formatDate(booking.checkIn);
    document.getElementById('welcomeCheckOut').textContent = formatDate(booking.checkOut);
    document.getElementById('welcomeNights').textContent = `${booking.nights} Night${booking.nights > 1 ? 's' : ''}`;
    document.getElementById('welcomeBedConfig').textContent = bedLabel(booking,booking.suites?.find(s=>s.name===suite)||{name:suite,bedConfig:session.bedConfig},State.formData);

    const chipsEl = document.getElementById('welcomeAmenities');
    chipsEl.innerHTML = (specs.amenities || []).map(a => `<span class="amenity-chip">${a}</span>`).join('');

    const isComplete = State.formData.Status === 'Complete';
    const ctaBtn = document.getElementById('welcomeCtaBtn');
    ctaBtn.textContent = isComplete ? 'Review / Edit Your Form' : State.formData.Status==='Partial' ? 'Continue Your Form' : 'Curate Your Stay';
  }

  // ── 7. Multi-step Form Flow ──
  const ALL_SECTIONS = [
    { id: 'sec-welcome', title: 'Welcome & Contact', stepNum: 'Step 1 of 11' },
    { id: 'sec-stay', title: 'Dates of Stay', stepNum: 'Step 2 of 11' },
    { id: 'sec-names', title: 'Guest Names & Visits', stepNum: 'Step 3 of 11' },
    { id: 'sec-dob', title: 'Dates of Birth', stepNum: 'Step 4 of 11' },
    { id: 'sec-nationality', title: 'Nationalities', stepNum: 'Step 5 of 11' },
    { id: 'sec-room', title: 'Bed Configuration', stepNum: 'Step 6 of 11' },
    { id: 'sec-diet', title: 'Dining & Bush Hospitality', stepNum: 'Step 7 of 11' },
    { id: 'sec-med', title: 'Medical Care & Peace of Mind', stepNum: 'Step 8 of 11' },
    { id: 'sec-interests', title: 'Your Kishindo Safari Experience', stepNum: 'Step 9 of 11' },
    { id: 'sec-celebrations', title: 'Celebrations & Special Requests', stepNum: 'Step 9b', conditional: () => (State.formData.ReasonsForStay || []).includes('A special occasion or celebration') },
    { id: 'sec-transport', title: 'Journey & Arrival Times', stepNum: 'Step 10 of 11' },
    { id: 'sec-contacts', title: 'Contact & Emergency Details', stepNum: 'Step 11 of 11' },
    { id: 'sec-insurance', title: 'Travel Insurance', stepNum: 'Security & Protection' },
    { id: 'sec-final', title: 'Final Details', stepNum: 'Final Note' }
  ];

  function evaluateVisibleSections() {
    State.visibleSections = ALL_SECTIONS.filter(s => !s.conditional || s.conditional());
  }

  function startGuestForm() {
    resetGuestFormFields();
    evaluateVisibleSections();
    State.currentSectionIndex = 0;
    State.showMissingFields=State.formData.Status==='Partial';
    setGuestSavePill('Changes save automatically');
    populateFormFields();
    syncConditionalFieldVisibility();
    renderCurrentSection();
    showScreen('guestFormScreen');
  }

  function renderCurrentSection() {
    evaluateVisibleSections();
    // Only the final-page button submits; recalculating conditional sections
    // must not implicitly submit a form.
    State.currentSectionIndex=Math.max(0,Math.min(State.currentSectionIndex,State.visibleSections.length-1));

    const currentSec = State.visibleSections[State.currentSectionIndex];
    document.querySelectorAll('.step-container').forEach(el => el.classList.remove('active'));

    const activeEl = document.getElementById(currentSec.id);
    syncGuestFieldsVisibility();
    syncConditionalFieldVisibility();
    updateDynamicGuestNames();
    if (activeEl) activeEl.classList.add('active');

    // Update progress bar
    const progressPct = Math.round(((State.currentSectionIndex + 1) / State.visibleSections.length) * 100);
    document.getElementById('formProgressFill').style.width = `${progressPct}%`;
    document.getElementById('formProgressText').textContent = `Step ${State.currentSectionIndex+1} of ${State.visibleSections.length} — ${currentSec.title}`;
    const sectionNumber = activeEl?.querySelector('.step-number');
    if(sectionNumber) sectionNumber.textContent = `Section ${State.currentSectionIndex+1} of ${State.visibleSections.length}`;
    if(State.showMissingFields) showGuestOutstanding(currentGuestCompletion());
    else {const panel=document.getElementById('completionMissingPanel');if(panel){panel.hidden=true;panel.textContent='';}}

    // Nav buttons
    document.getElementById('formPrevBtn').style.visibility = State.currentSectionIndex > 0 ? 'visible' : 'hidden';
    const nextBtn = document.getElementById('formNextBtn');
    const isLast = State.currentSectionIndex === State.visibleSections.length - 1;
    nextBtn.textContent = isLast ? 'Save & Submit' : 'Continue →';

    window.scrollTo(0, 0);
  }

  function setGuestSavePill(message,title='') {
    const pill=document.getElementById('autosavePill');
    if(pill){pill.textContent=message;pill.title=title;}
  }

  function clearGuestAutosaveTimer() {
    if(State.guestAutosaveTimer!=null)clearTimeout(State.guestAutosaveTimer);
    State.guestAutosaveTimer=null;
  }

  function scheduleGuestAutosave() {
    if(!State.activeSession||State.currentScreen!=='guestFormScreen'||State.guestSaving)return;
    clearGuestAutosaveTimer();
    State.guestDraftVersion=(State.guestDraftVersion||0)+1;
    setGuestSavePill('Saving…');
    const session=State.activeSession;
    // Debounce typing so we save drafts without sending a request per keystroke.
    State.guestAutosaveTimer=setTimeout(()=>{
      State.guestAutosaveTimer=null;
      if(State.activeSession===session)void runGuestAutosave();
    },750);
  }

  async function runGuestAutosave() {
    if(!State.activeSession||State.currentScreen!=='guestFormScreen'||State.guestSaving)return;
    if(State.guestAutosavePromise){State.guestAutosaveAgain=true;return State.guestAutosavePromise;}
    const session=State.activeSession;
    const saving=saveCurrentStepFields().catch(error=>{
      if(State.activeSession===session)showAutosaveError(error);
    });
    State.guestAutosavePromise=saving;
    try{await saving;}
    finally{
      if(State.guestAutosavePromise===saving)State.guestAutosavePromise=null;
      const again=State.guestAutosaveAgain;
      State.guestAutosaveAgain=false;
      if(again&&State.activeSession===session&&!State.guestSaving&&State.guestAutosaveTimer==null)void runGuestAutosave();
    }
  }

  async function runGuestFormAction(action) {
    if(State.guestSaving)return false;
    State.guestSaving=true;
    clearGuestAutosaveTimer();
    State.guestAutosaveAgain=false;
    const active=document.querySelector('.step-container.active');
    if(active)active.inert=true;
    const buttons=['formNextBtn','formPrevBtn'].map(id=>document.getElementById(id)).filter(Boolean);
    buttons.forEach(button=>button.disabled=true);
    try{
      // Serialize saves: a background request must finish before a newer
      // response is written or the user proceeds to another section.
      if(State.guestAutosavePromise)await State.guestAutosavePromise;
      await action();
      return true;
    }
    catch(error){showAutosaveError(error);alert(error?.message||'Your answers could not be saved. Please retry.');return false;}
    finally{if(active)active.inert=false;State.guestSaving=false;buttons.forEach(button=>button.disabled=false);}
  }

  async function nextFormStep() {
    return runGuestFormAction(async()=>{
      await saveCurrentStepFields(false);
      evaluateVisibleSections();
      if(State.currentSectionIndex>=State.visibleSections.length-1){
        await completeFormSubmission();
      }else{
        await saveCurrentStepFields();
        State.currentSectionIndex++;
        renderCurrentSection();
      }
    });
  }

  async function prevFormStep() {
    return runGuestFormAction(async()=>{
      await saveCurrentStepFields();
      if(State.currentSectionIndex>0){State.currentSectionIndex--;renderCurrentSection();}
      else showScreen('guestWelcomeScreen');
    });
  }

  function getActiveGuestCount() {
    let count = 1;
    const g2 = document.querySelector("input[name='HasGuest2']:checked")?.value || State.formData.HasGuest2;
    const g3 = document.querySelector("input[name='HasGuest3']:checked")?.value || State.formData.HasGuest3;
    const g4 = document.querySelector("input[name='HasGuest4']:checked")?.value || State.formData.HasGuest4;
    if (g2 === "Yes") count = 2;
    if (g2 === "Yes" && g3 === "Yes") count = 3;
    if (g2 === "Yes" && g3 === "Yes" && g4 === "Yes") count = 4;
    const booked = State.activeSession ? getSuiteGuestCount(State.activeSession.booking,State.activeSession.suite) : 1;
    return Math.min(suiteCapacity(State.activeSession?.suite),Math.max(count,booked));
  }

  function updateDynamicGuestNames() {
    for (let i = 1; i <= 4; i++) {
      const inp = document.querySelector(`input[name="Guest${i}FullName"]`);
      const val = (inp ? inp.value.trim() : "") || State.formData[`Guest${i}FullName`] || "";
      const guestType = State.formData[`Guest${i}Type`];
      const displayName = val || (guestType ? `${guestType} Guest ${i}` : (i === 1 ? "Guest 1" : `Guest ${i}`));
      const possessive = val ? (val.endsWith("s") ? `${val}'` : `${val}'s`) : `${displayName}'s`;

      // 1. Visited before question
      const visitedLbl = document.getElementById(`lbl_Guest${i}VisitedBefore`);
      if (visitedLbl) {
        if (i === 1) {
          visitedLbl.textContent = val ? `Has ${val} visited Kishindo before?` : "Have you visited Kishindo before?";
        } else {
          visitedLbl.textContent = val ? `Has ${val} visited Kishindo before?` : `Has ${displayName} visited Kishindo before?`;
        }
      }

      // 2. Section 4: DOB label
      const dobLbl = document.getElementById(`lbl_Guest${i}DOB`);
      if (dobLbl) {
        dobLbl.innerHTML = `Date of Birth — ${escapeImportHtml(displayName)} <span class="req">*</span>`;
      }

      // 3. Section 5: Nationality label
      const natLbl = document.getElementById(`lbl_Guest${i}Nationality`);
      if (natLbl) {
        natLbl.innerHTML = `Nationality — ${escapeImportHtml(displayName)} <span class="req">*</span>`;
      }

      // 4. Section 7: Dietary labels
      const dietTitle = document.getElementById(`lbl_dietTitle${i}`);
      if (dietTitle) {
        dietTitle.textContent = val || guestType ? `${possessive} Dietary Requirements` : (i === 1 ? "Dietary Requirements" : `Guest ${i} Dietary Requirements`);
      }
      const dietQuestion = document.getElementById(`lbl_Guest${i}HasDiet`);
      if (dietQuestion) {
        dietQuestion.innerHTML = escapeImportHtml(val || guestType ? `Does ${displayName} have any dietary requirements or food allergies?` : (i === 1 ? "Do you have any dietary requirements or food allergies?" : `Does Guest ${i} have any dietary requirements or food allergies?`))+' <span class="req">*</span>';
      }
      const dietReq = document.getElementById(`lbl_Guest${i}DietaryRequirements`);
      if (dietReq) {
        dietReq.innerHTML = val ? `Special Dietary Requirements — ${escapeImportHtml(val)} <span class="req">*</span>` : (i === 1 ? "Special Dietary Requirements <span class=\"req\">*</span>" : `Special Dietary Requirements — Guest ${i} <span class=\"req\">*</span>`);
      }

      // 5. Section 8: Medical labels
      const medTitle = document.getElementById(`lbl_medTitle${i}`);
      if (medTitle) {
        medTitle.textContent = val || guestType ? `${possessive} Medical Safety` : (i === 1 ? "Medical Safety" : `Guest ${i} Medical Safety`);
      }
      const medQuestion = document.getElementById(`lbl_Guest${i}HasMed`);
      if (medQuestion) {
        medQuestion.innerHTML = escapeImportHtml(val || guestType ? `Does ${displayName} have any medical conditions, allergies, or mobility requirements?` : (i === 1 ? "Do you have any medical conditions, asthma, severe allergies, or mobility requirements?" : `Does Guest ${i} have any medical conditions, allergies, or mobility requirements?`))+' <span class="req">*</span>';
      }
      const medReq = document.getElementById(`lbl_Guest${i}MedicalConditions`);
      if (medReq) {
        medReq.innerHTML = val ? `Medical Conditions / Allergies / Mobility — ${escapeImportHtml(val)} <span class="req">*</span>` : (i === 1 ? "Medical Conditions / Allergies / Mobility <span class=\"req\">*</span>" : `Medical Conditions / Allergies / Mobility — Guest ${i} <span class=\"req\">*</span>`);
      }

      // 6. Section 3 guest header
      const headerTitle = document.getElementById(`guest${i}HeaderTitle`);
      if (headerTitle) {
        headerTitle.textContent = val || guestType ? displayName : (i === 1 ? "Guest Details" : `Guest ${i}`);
      }
    }
  }

  function syncGuestFieldsVisibility() {
    const count = getActiveGuestCount();
    [2, 3, 4].forEach(i => {
      const guestBlock = document.getElementById(`guestBlock${i}`);
      if (guestBlock) guestBlock.style.display = i <= count ? "block" : "none";
      const show = i <= count;
      const dob = document.getElementById("dobGroup" + i);
      if (dob) dob.style.display = show ? "block" : "none";
      const nat = document.getElementById("natGroup" + i);
      if (nat) nat.style.display = show ? "block" : "none";
      const dietBlock = document.getElementById("dietBlock" + i);
      if (dietBlock) dietBlock.style.display = show ? "block" : "none";
      const medBlock = document.getElementById("medBlock" + i);
      if (medBlock) medBlock.style.display = show ? "block" : "none";
    });

    // Check suite capacity in Section 3
    const suiteName = State.activeSession?.suite;
    const g3Block = document.getElementById("guestBlock2")?.querySelector("[data-field='HasGuest3']")?.closest(".field-group");
    const g4Block = document.getElementById("guestBlock3")?.querySelector("[data-field='HasGuest4']")?.closest(".field-group");
    
    const capacity=suiteCapacity(suiteName);
    if(g3Block)g3Block.style.display=capacity>=3?'block':'none';
    if(g4Block)g4Block.style.display=capacity>=4?'block':'none';

    // Bed Configuration: Show Guest 3 and Guest 4 bed options if active
    const bed3Group = document.getElementById("bedConfigGroupGuest3");
    if (bed3Group) bed3Group.style.display = (count >= 3 && capacity >= 3) ? "block" : "none";

    const bed4Group = document.getElementById("bedConfigGroupGuest4");
    if (bed4Group) bed4Group.style.display = (count >= 4 && capacity >= 4) ? "block" : "none";

    // Day bed informative notice on Step 6
    const noticeBox = document.getElementById("dayBedNoticeBox");
    if (noticeBox) {
      if (count === 3) {
        noticeBox.style.display = "block";
        noticeBox.innerHTML = "<strong>✨ Suite Bedding Overview:</strong> For your party of 3 guests, your suite will feature your selected primary bed configuration (King or Twin single beds) plus 1 dedicated luxury day bed for Guest 3.";
      } else if (count >= 4) {
        noticeBox.style.display = "block";
        noticeBox.innerHTML = "<strong>✨ Suite Bedding Overview:</strong> For your party of 4 guests, your suite will feature your selected primary bed configuration (King or Twin single beds) plus 2 dedicated luxury day beds for Guests 3 and 4.";
      } else {
        noticeBox.style.display = "none";
      }
    }

    // Sync visit year toggles
    for (let i = 1; i <= 4; i++) {
      const checkedVisited = document.querySelector(`input[name="Guest${i}VisitedBefore"]:checked`)?.value;
      const isVisited = checkedVisited !== undefined ? checkedVisited : State.formData[`Guest${i}VisitedBefore`];
      const vyGroup = document.getElementById(`visitYearGroup${i}`);
      if (vyGroup) vyGroup.style.display = isVisited === "Yes" ? "block" : "none";

      const checkedDiet = document.querySelector(`input[name="Guest${i}HasDiet"]:checked`)?.value;
      const hasDiet = checkedDiet !== undefined ? checkedDiet : State.formData[`Guest${i}HasDiet`];
      const dietBox = document.getElementById(`dietDetailBox${i}`);
      if (dietBox) dietBox.style.display = hasDiet === "Yes" ? "block" : "none";

      const checkedMed = document.querySelector(`input[name="Guest${i}HasMed"]:checked`)?.value;
      const hasMed = checkedMed !== undefined ? checkedMed : State.formData[`Guest${i}HasMed`];
      const medBox = document.getElementById(`medDetailBox${i}`);
      if (medBox) medBox.style.display = hasMed === "Yes" ? "block" : "none";
    }
  }

  async function saveCurrentStepFields(shouldSave = true) {
    const activeEl = document.querySelector('.step-container.active');
    if (!activeEl) return;

    activeEl.querySelectorAll('input[type="text"], input[type="email"], input[type="date"], input[type="tel"], input[type="time"], textarea').forEach(inp => {
      if (!inp.name) return;
      if(inp.name==='SelfDriveDeparture' && !activeEl.querySelector('[data-field="TransportMethod"] input[value="Self-driving"]:checked'))return;
      const flightMatch=/^(Inbound|Outbound)(Airline|FlightNumber|FlightTime)$/.exec(inp.name);
      if(flightMatch){const used=activeEl.querySelector(`input[name="${flightMatch[1]}FlightUsed"]:checked`)?.value||State.formData[flightMatch[1]+'FlightUsed'];if(used!=='Yes')return;}
      const guestMatch=/^Guest([1-4])/.exec(inp.name);
      if (guestMatch && Number(guestMatch[1])>getActiveGuestCount()) return;
      const value = inp.value.trim();
      if (/^Guest[1-4]FullName$/.test(inp.name) && value !== State.formData[inp.name]) {
        const stem = inp.name.replace(/FullName$/, "");
        const parts = splitImportFullName(value);
        State.formData[stem + "Prefix"] = parts.prefix;
        State.formData[stem + "FirstName"] = parts.firstName;
        State.formData[stem + "Surname"] = parts.surname;
      }
      State.formData[inp.name] = value;
    });

    activeEl.querySelectorAll('.options-grid[data-field]').forEach(grid => {
      const field = grid.dataset.field;
      const hasGuest=/^HasGuest([2-4])$/.exec(field);
      if(hasGuest&&Number(hasGuest[1])>suiteCapacity(State.activeSession?.suite))return;
      const guestMatch=/^Guest([1-4])/.exec(field);
      if (guestMatch && Number(guestMatch[1])>getActiveGuestCount()) return;
      const isRadio = grid.dataset.type === 'radio';
      if (isRadio) {
        const checked = grid.querySelector('input[type="radio"]:checked');
        if (checked) State.formData[field] = checked.value;
      } else {
        const checks = Array.from(grid.querySelectorAll('input[type="checkbox"]:checked')).map(c => c.value);
        State.formData[field] = checks;
      }
    });

    // Save a stable copy of the draft without blocking on mandatory answers.
    if (State.activeSession && shouldSave) {
      const session=State.activeSession,revision=State.guestDraftVersion||0;
      const completion=currentGuestCompletion();
      const draft=JSON.parse(JSON.stringify(State.formData));
      const saved=await DataStore.saveResponse(session.nbid,session.suite,draft,completion.status==='Complete');
      // A response from an older draft cannot make newer unsaved text appear saved.
      if(State.activeSession!==session||(State.guestDraftVersion||0)!==revision)return;
      State.formData.Status=saved?.completion?.status || completion.status;
      if(State.showMissingFields) showGuestOutstanding(saved?.completion || completion);
      if(saved?.notificationWarning)showAutosaveError({saved:true,message:saved.notificationWarning});
      else flashAutosave();
    }
  }

  function showAutosaveError(error) {
    console.error('[Kishindo] Guest form autosave failed:', error);
    const pill = document.getElementById('autosavePill');
    if (pill) {
      pill.textContent = error?.saved ? 'Saved — notification failed' : 'Save failed — please retry';
      pill.title = error?.message || '';
    }
  }

  function flashAutosave() {
    setGuestSavePill('✓ Saved');
  }

  function syncSelfDriveField() {
    const group=document.getElementById('selfDriveDepartureGroup');
    const checkbox=document.querySelector('[data-field="TransportMethod"] input[value="Self-driving"]');
    const selected=checkbox ? checkbox.checked : (State.formData.TransportMethod||[]).includes('Self-driving');
    if(group)group.style.display=selected?'block':'none';
  }

  function syncInterestChoices(checkbox) {
    if(!checkbox?.checked)return;
    const grid=checkbox.closest('[data-field="ReasonsForStay"]');
    if(!grid)return;
    grid.querySelectorAll('input[type="checkbox"]').forEach(choice=>{
      if(choice!==checkbox && (checkbox.value==='N/A'||choice.value==='N/A')){
        choice.checked=false;
        choice.closest('.option-card')?.classList.remove('selected');
      }
    });
  }

  function syncConditionalFieldVisibility() {
    const data = State.formData;
    syncSelfDriveField();
    for(const direction of ['Inbound','Outbound']){
      const fields=document.getElementById(direction.toLowerCase()+'FlightFields');
      if(fields)fields.style.display=data[direction+'FlightUsed']==='Yes'?'block':'none';
      const note=document.getElementById(direction.toLowerCase()+'ImportedFlightDetails');
      if(note){const extra=flightReportLines(data,direction,getActiveGuestCount()).slice(1);note.hidden=!extra.length;note.textContent=extra.length?'Other imported flight information: '+extra.join('; '):'';}
    }
    // Visit year groups (1–4)
    for (let i = 1; i <= 4; i++) {
      const visitEl = document.getElementById(`visitYearGroup${i}`);
      if (visitEl) visitEl.style.display = data[`Guest${i}VisitedBefore`] === 'Yes' ? 'block' : 'none';
    }
    // Dietary detail boxes (1–4)
    for (let i = 1; i <= 4; i++) {
      const dietEl = document.getElementById(`dietDetailBox${i}`);
      if (dietEl) dietEl.style.display = data[`Guest${i}HasDiet`] === 'Yes' ? 'block' : 'none';
    }
    // Medical detail boxes (1–4)
    for (let i = 1; i <= 4; i++) {
      const medEl = document.getElementById(`medDetailBox${i}`);
      if (medEl) medEl.style.display = data[`Guest${i}HasMed`] === 'Yes' ? 'block' : 'none';
    }
  }

  function resetGuestFormFields() {
    const root = document.getElementById('guestFormScreen');
    if (!root) return;
    root.querySelectorAll('input, textarea, select').forEach(input => {
      if (input.type === 'radio' || input.type === 'checkbox') {
        input.checked = input.defaultChecked;
        input.closest('.option-card')?.classList.toggle('selected', input.checked);
      } else if (input.tagName === 'SELECT') {
        input.selectedIndex = Array.from(input.options).findIndex(option => option.defaultSelected);
        if (input.selectedIndex < 0) input.selectedIndex = 0;
      } else {
        input.value = input.defaultValue || '';
      }
    });
  }

  function populateFormFields() {
    const data = State.formData;
    for (const [key, val] of Object.entries(data)) {
      if (!val) continue;
      const radios = document.querySelectorAll(`input[type="radio"][name="${key}"]`);
      if (radios.length) {
        radios.forEach(radioOption => {
          radioOption.checked = false;
          radioOption.closest('.option-card')?.classList.remove('selected');
        });
      }
      const radio = Array.from(radios).find(option => option.value === String(val));
      if (radio) {
        radio.checked = true;
        radio.closest('.option-card')?.classList.add('selected');
      }
      if (radios.length) {
        if(!radio&&/^Guest[34]BedConfig$/.test(key)&&radios.length===1){radios[0].checked=true;radios[0].closest('.option-card')?.classList.add('selected');}
        continue;
      }

      // Checkboxes (also support older imports containing a single text value).
      const checkboxGrid = document.querySelector(`.options-grid[data-field="${key}"][data-type="checkbox"]`);
      if (Array.isArray(val) || checkboxGrid) {
        (Array.isArray(val)?val:[val]).forEach(v => {
          const grid = document.querySelector(`.options-grid[data-field="${key}"]`);
          const cb = Array.from(grid?.querySelectorAll('input[type="checkbox"]') || []).find(input => input.value === v);
          if (cb) {
            cb.checked = true;
            cb.closest('.option-card')?.classList.add('selected');
          }
        });
        continue;
      }

      const inp = document.querySelector(`[name="${key}"]`);
      if (inp && (inp.tagName === 'TEXTAREA' || (inp.tagName === 'INPUT' && !['radio', 'checkbox'].includes(inp.type)))) {
        inp.value = inp.type==='time'?normalizeFlightTime(val):val;
      }
    }
  }

  function currentGuestCompletion() {
    const session=State.activeSession;
    return evaluateSuiteCompletion(session?.booking||{},session?.booking?.suites?.find(s=>s.name===session.suite)||{},State.formData);
  }

  function showGuestOutstanding(completion) {
    const panel=document.getElementById('completionMissingPanel');
    if(!panel)return;
    panel.hidden=!completion.outstanding.length;
    if(panel.hidden){panel.innerHTML='';return;}
    const groups=new Map();
    for(const item of completion.outstanding){
      if(!groups.has(item.section))groups.set(item.section,[]);
      groups.get(item.section).push(item.label);
    }
    panel.innerHTML=`<strong>Still to complete (${completion.outstanding.length})</strong><p style="font-size:13px;margin:6px 0;">You can continue and submit at the end with the information you have. Return later to complete these outstanding items.</p>`+
      [...groups.entries()].map(([section,items])=>`<div style="margin-top:8px;font-size:13px;"><button type="button" class="btn btn-outline btn-sm" data-missing-section="${escapeImportHtml(section)}">Review ${escapeImportHtml(ALL_SECTIONS.find(s=>s.id===section)?.title||'details')}</button><ul style="margin:4px 0 0 20px;">${items.map(label=>`<li>${escapeImportHtml(label)}</li>`).join('')}</ul></div>`).join('');
    panel.querySelectorAll('[data-missing-section]').forEach(button=>button.addEventListener('click',async()=>{
      await runGuestFormAction(async()=>{
        await saveCurrentStepFields();
        evaluateVisibleSections();
        const index=State.visibleSections.findIndex(s=>s.id===button.dataset.missingSection);
        if(index>=0){State.currentSectionIndex=index;renderCurrentSection();}
      });
    }));
  }

  function renderGuestSubmission(completion,warning) {
    const fullyComplete=completion.status==='Complete';
    const count=completion.outstanding.length;
    const heading=document.getElementById('guestSubmissionHeading');
    const message=document.getElementById('guestSubmissionMessage');
    const status=document.getElementById('guestSubmissionStatus');
    const edit=document.getElementById('guestSubmissionEditBtn');
    const warningEl=document.getElementById('guestSubmissionWarning');
    if(heading)heading.textContent=fullyComplete?'Your Stay is Being Curated':'Your Information Has Been Saved';
    if(message)message.textContent=fullyComplete
      ?'Thank you for sharing your preferences with us. Our team has received your information and is preparing for your stay.'
      :'Thank you for sharing the information you have. You can return at any time using your suite PIN to add the remaining details.';
    if(status){
      status.textContent=fullyComplete?'Complete — all mandatory information received':`Submitted · ${count} outstanding field${count===1?'':'s'}`;
      status.classList.toggle('is-partial',!fullyComplete);
    }
    if(edit)edit.textContent=fullyComplete?'Edit My Answers':'Review / Complete Outstanding Information';
    if(warningEl){warningEl.hidden=!warning;warningEl.textContent=warning||'';}
    showScreen('guestCompleteScreen');
  }

  async function completeFormSubmission() {
    await saveCurrentStepFields(false);
    if(!State.activeSession)throw new Error('Your guest session has expired. Please sign in with your suite PIN.');
    let completion=currentGuestCompletion(),warning;
    const saved=await DataStore.saveResponse(State.activeSession.nbid,State.activeSession.suite,State.formData,completion.status==='Complete',{submitted:true});
    completion=saved?.completion||completion;
    warning=saved?.notificationWarning;
    State.formData.Status=completion.status;
    State.showMissingFields=completion.outstanding.length>0;
    showGuestOutstanding(completion);
    // Completing every mandatory field is a status calculation, not a condition
    // of submission. An incomplete form is saved and acknowledged just as a complete one.
    renderGuestSubmission(completion,warning);
  }

  // Preserve previously saved flight text inside the consolidated travel fields.
  function travelInformation(response, direction, guestNumber) {
    const field = direction === "arrival" ? "ArrivalDetails" : "DepartureDetails";
    const legacyField = direction === "arrival" ? "FlightInDetails" : "FlightOutDetails";
    const primary = String((guestNumber && response[`Guest${guestNumber}${field}`]) || response[field] || "").trim();
    const legacy = String(response[legacyField] || "").trim();
    if (!legacy || primary.includes(legacy)) return primary;
    return [primary, legacy].filter(Boolean).join("; ");
  }

  const FLIGHT_DIRECTIONS=['Inbound','Outbound'];
  const FLIGHT_FIELDS=['FlightUsed','Airline','FlightNumber','FlightTime'];
  const FLIGHT_KEYS=FLIGHT_DIRECTIONS.flatMap(direction=>FLIGHT_FIELDS.map(field=>direction+field));
  const FLIGHT_EXPORT_LABELS=['Inbound Flight Applies','Inbound Airline / Charter Operator','Inbound Flight Number','Inbound Flight Arrival Time (Local)','Outbound Flight Applies','Outbound Airline / Charter Operator','Outbound Flight Number','Outbound Flight Departure Time (Local)'];

  function flightSummary(form,direction,prefix='') {
    const value=key=>form?.[prefix+direction+key];
    if(value('FlightUsed')==='No')return 'No flight';
    const details=[value('Airline'),value('FlightNumber'),normalizeFlightTime(value('FlightTime'))].filter(Boolean).join(' · ');
    return details || (value('FlightUsed')==='Yes'?'Flight details outstanding':'Not yet confirmed');
  }

  function flightReportLines(form,direction,count) {
    const main=flightSummary(form,direction);
    const lines=[main];
    for(let i=1;i<=Math.min(4,count);i++){
      const prefix='Guest'+i;
      if(!FLIGHT_FIELDS.some(key=>!importBlank(form?.[prefix+direction+key])))continue;
      const details=flightSummary(form,direction,prefix);
      if(details!==main)lines.push((form?.[prefix+'FullName']||'Guest '+i)+' (imported): '+details);
    }
    return lines;
  }

  // ── 8. Staff Dashboard ──
  // Payment state is distinct from completion of a guest's information form.
  function isStaffAdmin() { return window.KishindoApp?.currentStaffRole==='admin'; }

  function configureBookingStageControl(id,currentStage='Provisional') {
    const select=document.getElementById(id);
    if(!select)return;
    const isCancelled=normalizeBookingStage(currentStage)==='Cancelled';
    const option=select.querySelector?.('option[value="Cancelled"]');
    if(option){option.disabled=!isStaffAdmin();option.hidden=!isStaffAdmin()&&!isCancelled;}
    select.disabled=!isStaffAdmin()&&isCancelled;
    select.value=normalizeBookingStage(currentStage);
  }

  function normalizeBookingStage(value) {
    const status = String(value || "").trim().toLowerCase().replace(/[_-]+/g, " ");
    if (/cancel/.test(status)) return "Cancelled";
    if (/provisional|quote|inquiry|enquiry|awaiting deposit|deposit due|pre deposit/.test(status)) return "Provisional";
    // Check unpaid/partial wording before positive payment keywords.
    if (/outstanding|balance due|unpaid|unsettled|not (?:fully )?(?:paid|settled|cleared)|part(?:ial(?:ly)?|ly) paid|partial payment|payment due|balance owing|pending payment/.test(status)) return "Outstanding Balance";
    if (/sanctuary ready|fully paid|paid in full|balance (?:cleared|paid|settled)|fully (?:settled|cleared)|full payment (?:received|cleared)|^paid$|^settled$|^cleared$/.test(status)) return "Fully Paid";
    if (/deposit (?:paid|received)|confirmed/.test(status)) return "Confirmed";
    return "Provisional";
  }

  function bookingStageBadge(stage) {
    return {
      "Cancelled": "badge-cancelled",
      "Confirmed": "badge-confirmed",
      "Fully Paid": "badge-paid",
      "Outstanding Balance": "badge-outstanding"
    }[normalizeBookingStage(stage)] || "badge-provisional";
  }

  function sortBookingsForDashboard(bookings) {
    const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
    return [...bookings].sort((a, b) => {
      // Undated reservations belong at the end. NBIDs are numeric identifiers,
      // so 99 must sort before 100 even when stored as text.
      const dateA = strictImportDate(a.checkIn) || '9999-12-31';
      const dateB = strictImportDate(b.checkIn) || '9999-12-31';
      const idA = String(a.nbid ?? '');
      const idB = String(b.nbid ?? '');
      return dateA.localeCompare(dateB) || collator.compare(idA, idB) || idA.localeCompare(idB);
    });
  }

  async function loadStaffDashboard() {
    const request=State.staffDashboardLoad=(State.staffDashboardLoad||0)+1;
    const snapshot = await DataStore.getExportSnapshot();
    if(request!==State.staffDashboardLoad)return;
    const bookings=sortBookingsForDashboard(snapshot.bookings.map(row=>({...row.booking_data,nbid:String(row.nbid),stage:normalizeBookingStage(row.booking_data.stage)})));
    const responses=new Map(snapshot.responses.map(row=>[exportPairKey(row.nbid,row.suite),row.response_data]));
    State.staffCompletion=new Map();
    State.staffResponseCache=responses;
    for(const booking of bookings)for(const suite of booking.suites||[]){
      const key=exportPairKey(booking.nbid,suite.name);
      State.staffCompletion.set(key,evaluateSuiteCompletion(booking,suite,responses.get(key)));
    }
    State.staffBookings = bookings;
    const groups = duplicateSuitePinGroups(bookings);
    const warning = document.getElementById('duplicatePinWarning');
    if (warning) {
      warning.hidden = !groups.length;
      warning.textContent = groups.length ? `${groups.length} duplicate suite PIN group(s) detected. The affected PINs are blocked from guest login. Replace the duplicate PINs before sharing them with guests.` : '';
    }
    renderBookingsList(bookings);
  }

  function bookingOccupancy(booking) {
    const totals={count:0,adults:0,children:0,unknown:0};
    for(const suite of booking.suites||[]){
      const r=State.staffResponseCache?.get(exportPairKey(booking.nbid,suite.name))||{};
      const o=suiteOccupancy(booking,suite,r);
      for(const k of Object.keys(totals))totals[k]+=o[k];
    }
    if(!totals.count){totals.count=Number(booking.guestCount)||0;totals.unknown=totals.count;}
    // Booking-level import counts, if explicitly recorded, are only used when
    // they match the room totals and do not contradict explicit guest types.
    if(totals.unknown&&Number.isInteger(booking.adultCount)&&Number.isInteger(booking.childCount)&&booking.adultCount>=totals.adults&&booking.childCount>=totals.children&&booking.adultCount+booking.childCount===totals.count){
      totals.adults=booking.adultCount;totals.children=booking.childCount;totals.unknown=0;
    }
    return totals;
  }
  function renderBookingsList(bookings) {
    const listEl = document.getElementById('staffBookingsList');
    if (!bookings.length) {
      listEl.innerHTML = '<p style="text-align:center;padding:40px;color:var(--charcoal-muted);">No reservations found.</p>';
      return;
    }

    listEl.innerHTML = bookings.map(b => {
      const stageClass = bookingStageBadge(b.stage);
      const stageBadge = `<span class="badge-status ${stageClass}" style="margin-right:8px;">${normalizeBookingStage(b.stage)}</span>`;
      const suiteBadges = (b.suites || []).map(s => {
        const completion=State.staffCompletion?.get(exportPairKey(b.nbid,s.name)) || evaluateSuiteCompletion(b,s,null);
        const statusClass=completion.status==="Complete"?"badge-complete":completion.status==="Partial"?"badge-partial":"badge-pending";
        const title=completion.outstanding.map(item=>item.label).join('; ');
        return `<span class="badge-status ${statusClass}" style="margin-right:6px;" title="${escapeImportHtml(title)}">${escapeImportHtml(s.name)}: ${completion.status}${completion.outstanding.length?` · ${completion.outstanding.length} outstanding`:''}</span>`;
      }).join("");

      return `
        <div class="booking-item-card" data-booking-nbid="${escapeImportHtml(b.nbid)}">
          <div class="booking-item-top">
            <div style="display:flex;align-items:center;flex-wrap:wrap;gap:4px;">${stageBadge}<span style="font-size:11px;font-weight:600;letter-spacing:0.12em;color:var(--charcoal-muted);">NBID ${escapeImportHtml(b.nbid)}${b.customerNumber ? ` · Client #${escapeImportHtml(b.customerNumber)}` : ''} · ${escapeImportHtml(b.bookingType === 'Agent' && b.agentName ? `${b.agentName} (Agent)` : b.bookingType)}</span></div>
            <span style="font-size:12px;color:var(--brand-ochre);font-weight:600;">Check-in: ${formatDate(b.checkIn)}</span>
          </div>
          <div class="booking-guest-title">${escapeImportHtml(b.contactName)}</div>
          <div style="font-size:13px;color:var(--charcoal-muted);margin:4px 0 12px;">
            ${formatDate(b.checkIn)} to ${formatDate(b.checkOut)} (${escapeImportHtml(b.nights)} nights) · ${escapeImportHtml(occupancyLabel(bookingOccupancy(b)))}
          </div>
          <div>${suiteBadges}</div>
        </div>
      `;
    }).join('');
    listEl.querySelectorAll('[data-booking-nbid]').forEach(card=>card.addEventListener('click',()=>window.KishindoApp.openBookingDetail(card.dataset.bookingNbid)));
  }

  function staffHistory(nbid, mode='push') {
    if(!window.history || !window.history.replaceState)return;
    const prev=window.history.state?.kishindoStaffView;
    if(mode==='none')return;
    const next={nbid:nbid==null?null:String(nbid)};
    if(mode==='replace'||!prev||prev.nbid===next.nbid)window.history.replaceState({...window.history.state,kishindoStaffView:next},'');
    else window.history.pushState({...window.history.state,kishindoStaffView:next},'');
  }
  function detailControlsDisabled(disabled) {
    const detail=document.getElementById('staffBookingDetail');
    for(const button of detail?.querySelectorAll?.('button:not([data-staff-back]):not([data-retry-outstanding])')||[])button.disabled=disabled;
  }
  async function openBookingDetail(nbid, historyMode='push') {
    if(!window.KishindoApp.currentStaffRole)return;
    clearOpsTemplates();
    staffHistory(nbid,historyMode);
    State.staffDashboardLoad=(State.staffDashboardLoad||0)+1;
    State.selectedBookingNBID = nbid;
    const loadID=State.staffDetailLoad=(State.staffDetailLoad||0)+1;
    const isCurrent=()=>State.staffDetailLoad===loadID && String(State.selectedBookingNBID)===String(nbid) && Boolean(window.KishindoApp.currentStaffRole);
    const panel=document.getElementById('bookingOutstandingPanel');
    if(panel)panel.innerHTML='<p class="outstanding-message" role="status">Checking outstanding guest information…</p>';
    // Never leave the previous reservation's guest details visible during loading.
    for(const id of ['opsSummaryOutput','emailPreviewOutput','roomingDetailsContainer']){
      const el=document.getElementById(id);if(el)el.textContent='';
    }

    document.getElementById('staffDashboardMain').style.display = 'none';
    const detailEl = document.getElementById('staffBookingDetail');
    detailEl.style.display = 'block';
    window.scrollTo?.(0,0);
    detailControlsDisabled(true);
    for(const id of ['detailNbidTitle','detailStayInfo','detailStageBadge','detailAuditTrail','detailAgentRow','detailContactRow']){
      const node=document.getElementById(id);if(node)node.textContent='';
    }
    const titleEl=document.getElementById('detailNbidTitle');if(titleEl)titleEl.textContent='Loading reservation…';
    let booking;
    try {
      booking=await DataStore.getStaffBooking(nbid);
      if(!isCurrent())return;
      if(!booking)throw new Error('This reservation no longer exists or is not available.');
      const index=State.staffBookings.findIndex(b=>String(b.nbid)===String(nbid));
      if(index>=0)State.staffBookings[index]=booking;else State.staffBookings.push(booking);
    } catch(error) {
      if(!isCurrent())return;
      if(panel)panel.innerHTML='<p class="outstanding-message" role="alert">Reservation could not be loaded. <button type="button" class="btn btn-outline btn-sm" data-retry-outstanding>Retry</button></p>';
      panel?.querySelector('[data-retry-outstanding]')?.addEventListener('click',()=>openBookingDetail(nbid,'none'));
      if(titleEl)titleEl.textContent='Reservation unavailable';
      return;
    }

    document.getElementById('detailNbidTitle').textContent = `Booking NBID ${booking.nbid}${booking.customerNumber ? ` (Client #${booking.customerNumber})` : ''} — ${booking.contactName}`;
    document.getElementById('detailStayInfo').textContent = `${formatDate(booking.checkIn)} to ${formatDate(booking.checkOut)} (${booking.nights} nights) · ${occupancyLabel(bookingOccupancy(booking))} · ${booking.bookingType}${booking.customerNumber ? ` · Client No: ${booking.customerNumber}` : ''}`;

    const auditEl = document.getElementById('detailAuditTrail');
    if (auditEl) {
      const auditParts = [];
      if (booking.importedBy) auditParts.push(`Imported by ${booking.importedBy}`);
      else if (booking.createdBy) auditParts.push(`Created by ${booking.createdBy}`);
      if (booking.updatedBy) auditParts.push(`Last updated by ${booking.updatedBy}${booking.updatedAt ? ` (${new Date(booking.updatedAt).toLocaleString('en-ZA')})` : ''}`);
      if (booking.cancelledBy && booking.stage === 'Cancelled') auditParts.push(`Cancelled by ${booking.cancelledBy}`);
      if (auditParts.length) {
        auditEl.style.display = 'block';
        auditEl.textContent = `Audit Trail: ${auditParts.join(' · ')}`;
      } else {
        auditEl.style.display = 'none';
      }
    }

    const agentBox = document.getElementById('detailAgentContactBox');
    if (agentBox) {
      if (booking.bookingType === 'Agent') {
        agentBox.style.display = 'block';
        const aRow = document.getElementById('detailAgentRow');
        if (aRow) aRow.innerHTML = `<strong>Booking Agency / DMC:</strong> ${escapeImportHtml(booking.agentName || 'Agent Direct')} ${booking.agentEmail ? `&lt;${escapeImportHtml(booking.agentEmail)}&gt;` : ''}`;
        const cRow = document.getElementById('detailContactRow');
        if (cRow) cRow.innerHTML = `<strong>Lead Guest Contact:</strong> ${escapeImportHtml(booking.contactName)} ${booking.contactEmail ? `&lt;${escapeImportHtml(booking.contactEmail)}&gt;` : ''}`;
      } else {
        const aRow = document.getElementById('detailAgentRow');
        const cRow = document.getElementById('detailContactRow');
        if (booking.contactEmail) {
          agentBox.style.display = 'block';
          if (aRow) aRow.innerHTML = `<strong>Booking Type:</strong> Direct Guest`;
          if (cRow) cRow.innerHTML = `<strong>Guest Contact Email:</strong> ${escapeImportHtml(booking.contactEmail)}`;
        } else {
          agentBox.style.display = 'none';
        }
      }
    }

    const stageBadgeEl = document.getElementById('detailStageBadge');
    if (stageBadgeEl) {
      const stageClass = bookingStageBadge(booking.stage);
      stageBadgeEl.className = `badge-status ${stageClass}`;
      stageBadgeEl.textContent = normalizeBookingStage(booking.stage);
    }

    const cancelBtn = document.getElementById('cancelBookingActionBtn');
    if (cancelBtn) {
      cancelBtn.style.display=isStaffAdmin()?'inline-block':'none';
      if (booking.stage === 'Cancelled') {
        cancelBtn.textContent = '🔄 Restore Booking';
        cancelBtn.style.color = 'var(--brand-ochre)';
      } else {
        cancelBtn.textContent = '🚫 Cancel Booking';
        cancelBtn.style.color = 'var(--error-rust)';
      }
    }

    // Show delete button for admin role only
    const deleteBtn = document.getElementById('deleteBookingBtn');
    if (deleteBtn) {
      const role = typeof DataStore.getUserRole === 'function'
        ? await DataStore.getUserRole()
        : (window.KishindoApp.currentStaffRole || 'staff');
      if(!isCurrent())return;
      deleteBtn.style.display = role === 'admin' ? 'inline-block' : 'none';
    }

    // Retrieve the latest answers, not a previous dashboard snapshot.
    let responses;
    try{
      responses=(await Promise.all((booking.suites||[]).map(async suite=>{
        const response=await DataStore.getResponse(booking.nbid,suite.name);
        return response?{...response,suite:suite.name}:null;
      }))).filter(Boolean);
    }catch(error){
      if(!isCurrent())return;
      if(panel)panel.innerHTML='<p class="outstanding-message" role="alert">Guest information could not be loaded. <button type="button" class="btn btn-outline btn-sm" data-retry-outstanding>Retry</button></p>';
      panel?.querySelector('[data-retry-outstanding]')?.addEventListener('click',()=>openBookingDetail(nbid,'none'));
      console.error('[Kishindo] Booking guest information could not be loaded:',error?.message||'Database error');
      return;
    }
    if(!isCurrent())return;
    renderBookingOutstanding(booking,responses);
    // Refresh the dashboard badges against exactly the answers checked here.
    State.staffCompletion ||= new Map();
    State.staffResponseCache ||= new Map();
    for(const suite of booking.suites||[])State.staffResponseCache.delete(exportPairKey(booking.nbid,suite.name));
    for(const response of responses)State.staffResponseCache.set(exportPairKey(booking.nbid,response.suite),response);
    document.getElementById('detailStayInfo').textContent = `${formatDate(booking.checkIn)} to ${formatDate(booking.checkOut)} (${booking.nights} nights) · ${occupancyLabel(bookingOccupancy(booking))} · ${booking.bookingType}`;
    for(const suite of booking.suites||[]){
      State.staffCompletion.set(exportPairKey(booking.nbid,suite.name),evaluateSuiteCompletion(booking,suite,responses.find(r=>r.suite===suite.name)));
    }
    renderBookingsList(State.staffBookings);

    // Render Ops Summary
    const summaryText = buildOperationsSummary(booking, responses);
    document.getElementById('opsSummaryOutput').innerHTML = operationsSummaryMarkup(summaryText);
    opsTemplateRecord={booking,responses};
    if(window.CopyTemplates){try{const data=await fetchOpsTemplates();if(!isCurrent())return;opsTemplates=data}catch{if(!isCurrent())return;opsTemplates=null}showOpsControls()}

    // Select the email template matching the booking stage, without assuming
    // an unknown/provisional payment state has actually been paid.
    const emailType = {
      "Fully Paid": "paid",
      "Outstanding Balance": "outstanding",
      "Confirmed": "confirmed",
      "Cancelled": "cancelled"
    }[normalizeBookingStage(booking.stage)] || "provisional";
    document.querySelectorAll('.email-tab-btn').forEach(button => button.classList.toggle('active', button.dataset.type === emailType));
    updateEmailPreview(booking, emailType);

    // Render Detailed Rooming Cards
    renderRoomingDetailCards(booking, responses);
    detailControlsDisabled(false);
  }

  // Staff edits are separate from guest submission and reservation metadata.
  // Only changed fields are sent; a version check protects concurrent edits.
  let staffGuestEditor=null,staffGuestEditorEpoch=0;
  function staffGuestFieldGroups(booking,suite,response={}) {
    const yesNo=['Yes','No'],count=Math.min(suiteCapacity(suite.name),evaluateSuiteCompletion(booking,suite,response).guestCount);
    const field=(key,label,type='text',options=[])=>({key,label,type,options});
    const shared=[field('PrimaryEmail','Primary contact email','email'),field('BookingAgency','Booking agency (or N/A)'),field('CheckInDate','Check-in date','date'),field('CheckOutDate','Check-out date','date'),
      field('RoomConfiguration','Primary suite bedding','select',['King Bed','Twin Beds']),
      field('ReasonsForStay','Reasons for stay / interests','multi',['Tiger photography','Cheetah photography','General wildlife photography','Bird photography','Professional photography or filming','Learning about tiger and cheetah behaviour','Conservation and wildlife education','A unique wildlife experience','A luxury lodge stay','A peaceful nature escape','A special occasion or celebration','Travelling with a photography group or tour leader','Visiting as part of a wider South African holiday','Returning to Kishindo after a previous visit','N/A']),
      field('ReasonsForStayOther','Other specific interests (or N/A)','textarea'),field('SpecialOccasions','Celebration details','textarea'),
      field('TransportMethod','Transport method','multi',['Private Road Shuttle from Bloemfontein','Private Charter Plane arriving in Gariep','Private Helicopter arriving in Gariep','Kishindo Road Shuttle from Gariep','Helicopter Transfer from Bloemfontein','Self-driving']),field('SelfDriveDeparture','Self-driving departure city / town'),
      field('ArrivalDetails','Arrival information','textarea'),field('InboundFlightUsed','Inbound flight','select',yesNo),field('InboundAirline','Inbound airline / charter operator'),field('InboundFlightNumber','Inbound flight number (or N/A)'),field('InboundFlightTime','Inbound scheduled arrival time','time'),
      field('DepartureDetails','Departure information','textarea'),field('OutboundFlightUsed','Outbound flight','select',yesNo),field('OutboundAirline','Outbound airline / charter operator'),field('OutboundFlightNumber','Outbound flight number (or N/A)'),field('OutboundFlightTime','Outbound scheduled departure time','time'),
      field('CheckInTime','Approximate check-in time','select',['14h00','15h00','16h00']),field('GuestContactNumbers','Guest mobile / WhatsApp numbers','textarea'),field('EmergencyContactDetails','Emergency contact details (or N/A)','textarea'),field('InsuranceDetails','Travel insurance details (or N/A)','textarea'),field('AdditionalInformation','Additional requests or notes (or N/A)','textarea'),field('HowDidYouHear','How you heard about Kishindo (or N/A)','textarea')];
    if(count<suiteCapacity(suite.name))shared.push(field('HasGuest'+(count+1),'Is another guest sharing the suite?','select',yesNo));
    const groups=[{label:'Suite / shared information',fields:shared}];
    for(let i=1;i<=count;i++){
      const prefix='Guest'+i,fields=[];
      if(i>1)fields.push(field('HasGuest'+i,'Confirm guest sharing the suite','select',yesNo));
      fields.push(field(prefix+'FullName','Full name'),field(prefix+'Type','Adult or child','select',['Adult','Child']),field(prefix+'VisitedBefore','Previous visit','select',yesNo),field(prefix+'VisitYear','Year of previous visit (or N/A)'),field(prefix+'DOB','Date of birth','date'),field(prefix+'Nationality','Nationality'),field(prefix+'HasDiet','Dietary requirements / food allergies','select',yesNo),field(prefix+'DietaryRequirements','Dietary details','textarea'),field(prefix+'HasMed','Medical conditions / allergies / mobility','select',yesNo),field(prefix+'MedicalConditions','Medical details','textarea'),field(prefix+'ArrivalDetails','Separate guest arrival information','textarea'),field(prefix+'DepartureDetails','Separate guest departure information','textarea'),field(prefix+'InsuranceDetails','Guest-specific insurance (or N/A)','textarea'),field(prefix+'CustomerNumber','Client number'));
      if(i>=3)fields.push(field(prefix+'BedConfig','Bed arrangement','select',[i===3?'Dedicated Day Bed (Single Bed)':'Second Dedicated Day Bed (Single Bed)']));
      groups.push({label:'Guest '+i,fields});
    }
    return groups;
  }
  function staffGuestValue(response,key){
    if(/^Guest[1-4]FullName$/.test(key)&&!response[key]){
      const stem=key.replace(/FullName$/,'');return [response[stem+'Prefix'],response[stem+'FirstName'],response[stem+'Surname']].filter(Boolean).join(' ');
    }
    return response[key]??'';
  }
  function staffGuestPatch(fields,original,values){
    const patch={};
    for(const f of fields){
      const value=values[f.key],before=staffGuestValue(original,f.key);
      if(JSON.stringify(value)===JSON.stringify(f.type==='multi'?(Array.isArray(before)?before:before?[before]:[]):String(before)))continue;
      patch[f.key]=value;
      if(/^Guest[1-4]FullName$/.test(f.key)){
        const stem=f.key.replace(/FullName$/,'');const parts=splitImportFullName(value);
        patch[stem+'Prefix']=parts.prefix;patch[stem+'FirstName']=parts.firstName;patch[stem+'Surname']=parts.surname;
      }
    }
    return patch;
  }
  function staffGuestControl(f,response){
    const e=escapeImportHtml,key=e(f.key),value=staffGuestValue(response,f.key);
    const id='staffGuest_'+key;
    let control;
    if(f.type==='select'){
      const options=[...new Set([...f.options,...(value?[String(value)]:[])])];
      control='<select id="'+id+'" name="'+key+'"><option value="">— Not answered —</option>'+options.map(v=>'<option value="'+e(v)+'"'+(value===v?' selected':'')+'>'+e(v)+'</option>').join('')+'</select>';
    }else if(f.type==='multi'){
      const chosen=Array.isArray(value)?value:value?[value]:[],options=[...new Set([...f.options,...chosen])];
      control='<div id="'+id+'" class="staff-edit-options">'+options.map(v=>'<label><input type="checkbox" name="'+key+'" value="'+e(v)+'"'+(chosen.includes(v)?' checked':'')+'> '+e(v)+'</label>').join('')+'</div>';
    }else if(f.type==='textarea')control='<textarea id="'+id+'" name="'+key+'" rows="3">'+e(value)+'</textarea>';
    else {
      // Legacy date/time strings that are not browser-compatible must not be silently erased.
      const type=(f.type==='date'&&value&&!/^\d{4}-\d{2}-\d{2}$/.test(value))||(f.type==='time'&&value&&!/^\d{2}:\d{2}$/.test(value))?'text':f.type;
      control='<input id="'+id+'" name="'+key+'" type="'+type+'" value="'+e(value)+'">';
    }
    return '<div class="field-group staff-guest-field"><label class="field-label" for="'+id+'">'+e(f.label)+'</label>'+control+'</div>';
  }
  function closeStaffGuestEditor(){
    staffGuestEditorEpoch++;staffGuestEditor=null;document.getElementById('staffGuestEditorModal')?.remove?.();
  }
  async function openStaffGuestEditor(suiteName,focusField=''){
    if(!isStaffAdmin())return;
    if(focusField==='guestCount'){openEditBookingModal();return;}
    const nbid=String(State.selectedBookingNBID||'');if(!nbid)return;
    closeStaffGuestEditor();const epoch=staffGuestEditorEpoch;
    const modal=document.createElement('div');modal.id='staffGuestEditorModal';modal.className='modal-overlay active';modal.style.zIndex='10020';
    modal.innerHTML='<div class="modal-window" role="dialog" aria-modal="true" aria-label="Edit guest information"><div class="modal-header"><strong>Edit guest information</strong><button type="button" class="btn btn-outline btn-sm" data-close-guest-editor>✕</button></div><div class="modal-body"><p role="status">Loading current guest answers…</p></div></div>';
    document.body.appendChild(modal);modal.querySelector('[data-close-guest-editor]').onclick=closeStaffGuestEditor;
    const body=modal.querySelector('.modal-body');
    try{
      if(await DataStore.getUserRole()!=='admin')throw Error('Only Administrators can edit guest information.');
      const booking=await DataStore.getStaffBooking(nbid),suite=booking?.suites?.find(s=>s.name===suiteName);
      if(!suite||normalizeBookingStage(booking.stage)==='Cancelled')throw Error('This suite is no longer available for editing.');
      let record;
      if(DataStore.db){
        const {data,error}=await DataStore.db.from('responses').select('response_data,updated_at').eq('nbid',nbid).eq('suite',suiteName).maybeSingle();
        if(error)throw error;record=data;
      }else{const response=await DataStore.getResponse(nbid,suiteName);record=response?{response_data:response,updated_at:response.updatedAt??null}:null;}
      if(epoch!==staffGuestEditorEpoch||!isStaffAdmin()||String(State.selectedBookingNBID)!==nbid)return;
      const original=record?.response_data||{},groups=staffGuestFieldGroups(booking,suite,original),fields=groups.flatMap(g=>g.fields);
      staffGuestEditor={nbid,suiteName,original,version:record?.updated_at??null,fields,booking,suite};
      body.innerHTML='<h3>'+escapeImportHtml(suiteName)+'</h3><p>Change only the information you know. Blank or outstanding answers may be completed later. Guest answers are saved separately from reservation changes.</p><form id="staffGuestEditorForm" novalidate>'+groups.map(g=>'<details class="outstanding-suite" open><summary>'+escapeImportHtml(g.label)+'</summary><div class="staff-guest-fields">'+g.fields.map(f=>staffGuestControl(f,original)).join('')+'</div></details>').join('')+'<p id="staffGuestEditorStatus" role="status"></p><div class="actions"><button type="submit" class="btn btn-ochre">Save guest information</button></div></form>';
      const form=body.querySelector('form');const baseline=new FormData(form);form.onsubmit=async event=>{
        event.preventDefault();const editor=staffGuestEditor;if(!editor||!isStaffAdmin()||editor.suiteName!==suiteName)return;
        const status=form.querySelector('#staffGuestEditorStatus'),button=form.querySelector('button[type=submit]'),data=new FormData(form),values={};
        for(const f of fields){if(f.type==='multi'){
          // Retain the original order so unrelated multi-select answers are never changed.
          const checked=data.getAll(f.key),before=staffGuestValue(original,f.key),prior=Array.isArray(before)?before:before?[before]:[];
          values[f.key]=[...prior.filter(v=>checked.includes(v)),...checked.filter(v=>!prior.includes(v))];
        }else values[f.key]=String(data.get(f.key)??'');}
        const changedFields=fields.filter(f=>f.type==='multi'?JSON.stringify(data.getAll(f.key))!==JSON.stringify(baseline.getAll(f.key)):data.get(f.key)!==baseline.get(f.key));
        const patch=staffGuestPatch(changedFields,original,values);
        if(!Object.keys(patch).length){status.textContent='No changes to save.';return;}
        button.disabled=true;status.textContent='Saving guest information…';
        try{
          if(DataStore.db)await DataStore.staffApiRequest('/api/staff/reservations',{method:'POST',body:{action:'edit-response',nbid,suite:suiteName,patch,version:editor.version}});
          else{const current=await DataStore.getResponse(nbid,suiteName)||{};if((current.updatedAt??null)!==editor.version)throw Error('Answers changed. Reopen the editor and retry.');const merged={...current,...patch};await DataStore.saveResponse(nbid,suiteName,merged,evaluateSuiteCompletion(booking,suite,merged).status==='Complete');}
          if(epoch!==staffGuestEditorEpoch)return;closeStaffGuestEditor();await openBookingDetail(nbid,'none');
        }catch(error){status.textContent=error?.message||'Could not save guest information. Your changes remain here.';button.disabled=false;}
      };
      const focused=document.getElementById('staffGuest_'+focusField.replace(/Conflict$/,''));
      if(focused){focused.closest('details').open=true;focused.scrollIntoView({block:'center'});(focused.matches('input,select,textarea')?focused:focused.querySelector('input'))?.focus();}
    }catch(error){if(epoch===staffGuestEditorEpoch)body.textContent=error?.message||'Unable to load guest information.';}
  }
  function renderEditGuestLinks(booking){
    const modal=document.getElementById('editBookingModal');if(!modal)return;
    modal.querySelector('#editBookingGuestLinks')?.remove();
    if(!isStaffAdmin()||normalizeBookingStage(booking.stage)==='Cancelled')return;
    const section=document.createElement('section');section.id='editBookingGuestLinks';section.className='outstanding-suite';
    section.innerHTML='<h3>Guest information</h3><p>Open any allocated suite to add or correct its guest answers. Save guest information separately from reservation changes.</p>';
    for(const suite of booking.suites||[]){const btn=document.createElement('button');btn.type='button';btn.className='btn btn-outline btn-sm';btn.textContent='Edit '+suite.name+' guest information';btn.onclick=()=>openStaffGuestEditor(suite.name);section.appendChild(btn);}
    const body=modal.querySelector('.modal-body');body?.prepend(section);
  }

  function renderBookingOutstanding(booking,responses) {
    const panel=document.getElementById('bookingOutstandingPanel');
    if(!panel)return;
    const suites=(booking.suites||[]).map(suite=>{
      const response=responses.find(r=>r.suite===suite.name)||null;
      return {suite,response,completion:evaluateSuiteCompletion(booking,suite,response)};
    });
    const total=suites.reduce((sum,s)=>sum+s.completion.outstanding.length,0);
    const incomplete=suites.filter(s=>s.completion.outstanding.length).length;
    if(!suites.length){
      panel.innerHTML='<div class="outstanding-heading"><h3>Outstanding guest information</h3></div><p class="outstanding-message">No suites allocated.</p>';
      return;
    }
    const header=`<div class="outstanding-heading"><h3>Outstanding guest information</h3><span class="${total?'outstanding-total':'badge-status badge-complete'}">${total?`${total} outstanding field${total===1?'':'s'} · ${incomplete} of ${suites.length} suite${suites.length===1?'':'s'}`:'All mandatory information complete'}</span></div>`;
    panel.innerHTML=header+suites.map(({suite,response,completion})=>{
      const name=escapeImportHtml(suite.name);
      const count=completion.outstanding.length;
      const statusClass=completion.status==='Complete'?'badge-complete':completion.status==='Partial'?'badge-partial':'badge-pending';
      const title=`<span class="outstanding-suite-title"><span>${name}</span><span class="badge-status ${statusClass}">${completion.status}${count?' · '+count+' outstanding':''}</span></span>`;
      if(!count)return `<div class="outstanding-suite outstanding-suite-complete">${title}</div>`;
      const groups=new Map();
      for(const item of completion.outstanding){
        const key=item.guest||0;
        if(!groups.has(key))groups.set(key,[]);
        groups.get(key).push({...item,label:item.label.replace(/^Guest \d+:\s*/,'')});
      }
      const groupsHtml=[...groups.entries()].sort(([a],[b])=>a-b).map(([guest,labels])=>{
        let person=guest?`Guest ${guest}`:'Suite / shared information';
        if(guest){
          const savedName=response?.[`Guest${guest}FullName`]||[response?.[`Guest${guest}FirstName`],response?.[`Guest${guest}Surname`]].filter(Boolean).join(' ');
          if(savedName)person+=' — '+savedName;
        }
        return `<div class="outstanding-group"><h4>${escapeImportHtml(person)} · ${labels.length} outstanding</h4><ul>${labels.map(item=>`<li>${isStaffAdmin()&&normalizeBookingStage(booking.stage)!=='Cancelled'?`<button type="button" class="staff-missing-field" data-suite="${name}" data-guest-field="${escapeImportHtml(item.field)}">${escapeImportHtml(item.label)} <span aria-hidden="true">✎</span></button>`:escapeImportHtml(item.label)}</li>`).join('')}</ul></div>`;
      }).join('');
      return `<details class="outstanding-suite" open><summary>${title}</summary><div class="outstanding-groups">${groupsHtml}</div></details>`;
    }).join('');
    panel.querySelectorAll?.('[data-guest-field]')?.forEach(button=>button.onclick=()=>openStaffGuestEditor(button.dataset.suite,button.dataset.guestField));
  }

  async function closeBookingDetail(historyMode='replace') {
    clearOpsTemplates();
    closeStaffGuestEditor();
    if(!window.KishindoApp.currentStaffRole)return;
    State.staffDetailLoad=(State.staffDetailLoad||0)+1;
    State.selectedBookingNBID=null;
    staffHistory(null,historyMode);
    document.getElementById('staffBookingDetail').style.display = 'none';
    document.getElementById('staffDashboardMain').style.display = 'block';
    const list=document.getElementById('staffBookingsList');
    if(list)list.innerHTML='<p role="status" style="padding:24px;">Refreshing reservations and guest information…</p>';
    const expected=(State.staffDashboardLoad||0)+1;
    try { await loadStaffDashboard(); }
    catch(error) {
      if(State.staffDashboardLoad!==expected||State.selectedBookingNBID!=null||!window.KishindoApp.currentStaffRole)return;
      if(list)list.innerHTML='<p role="alert" style="padding:24px;">Reservations could not refresh. Your session has been retained. <button type="button" class="btn btn-outline btn-sm" data-retry-dashboard>Retry</button></p>';
      list?.querySelector('[data-retry-dashboard]')?.addEventListener('click',()=>closeBookingDetail('none'));
      console.error('[Kishindo] Reservation refresh failed:',error?.message||'Database error');
    }
  }

  function buildOperationsSummary(booking, responses) {
    // NightsBridge lodge notes: exactly the seven approved operational categories.
    // Explicit N/A, No and None are genuine answers; unknown placeholders are not.
    const captured=value=>{
      if(Array.isArray(value))return value.map(captured).filter(Boolean).join(', ');
      if(value==null || !['string','number','boolean'].includes(typeof value))return '';
      const text=String(value).trim();
      return /^(?:tbc|tbd|pending(?: submission)?|unknown|not (?:yet )?(?:confirmed|provided|known|booked)|to be (?:confirmed|advised|determined)|awaiting confirmation|[-—])$/i.test(text)?'':text;
    };
    const nameValue=value=>{const text=captured(value);return /^(?:n\s*\/?\s*a|not applicable|none|nil|no)$/i.test(text)?'':text;};
    const suites=(booking.suites||[]).map(s=>{
      const form=responses.find(row=>row.suite===s.name)||{};
      const count=evaluateSuiteCompletion(booking,s,form).guestCount;
      return {s,form,count,people:Array.from({length:count},(_,i)=>{
        const prefix='Guest'+(i+1);
        const name=nameValue(form[prefix+'FullName'])||[form[prefix+'Prefix'],form[prefix+'FirstName'],form[prefix+'Surname']].map(nameValue).filter(Boolean).join(' ');
        return {prefix,name,label:name||s.name+' Guest '+(i+1),form};
      })};
    });
    const people=suites.flatMap(x=>x.people);
    const lines=[];
    // NightsBridge is a narrow plain-text editor. Put headings on their own
    // lines, separate sections and avoid joining distinct answers with semicolons.
    const physicalLines=value=>String(value).split(/\r\n?|\n|\u2028|\u2029/).map(line=>line.trim()).filter(Boolean);
    const beginSection=label=>{
      if(lines.length)lines.push('');
      lines.push('— '+label+':');
    };
    const section=(label,items)=>{
      const values=items.filter(Boolean).flatMap(physicalLines);
      if(!values.length)return;
      beginSection(label);
      lines.push(...values.map(value=>'    • '+value));
    };
    const groupedSection=(label,groups)=>{
      if(!groups.length)return;
      beginSection(label);
      for(const group of groups){
        lines.push('    • '+group.label+':');
        lines.push(...group.values.filter(Boolean).flatMap(physicalLines).map(value=>'        – '+value));
      }
    };
    const unique=items=>[...new Set(items.filter(Boolean))];

    const names=people.map(p=>p.name).filter(Boolean);
    section('Guest Names',names);

    // Put transport and actual structured flights inside the corresponding travel
    // notes, not in separate headings. Never add an unconfirmed-flight placeholder.
    // Combine identical arrangements across suites and guests, independently in
    // each direction. Identify the room or traveller only when plans differ.
    const travelKey=value=>String(value).replace(/\s+/g,' ').trim().toLowerCase();
    for(const [direction,field,flightDirection] of [['arrival','ArrivalDetails','Inbound'],['departure','DepartureDetails','Outbound']]){
      const groups=new Map();
      const addArrangement=(label,entries)=>{
        const seen=new Set();
        const values=entries.filter(Boolean).flatMap(physicalLines).filter(value=>{
          const key=travelKey(value);
          if(seen.has(key))return false;
          seen.add(key);return true;
        });
        if(!values.length)return;
        const key=travelKey(values.join(' '));
        if(!groups.has(key))groups.set(key,{values,labels:[]});
        const group=groups.get(key);
        if(!group.labels.includes(label))group.labels.push(label);
      };
      for(const {s,form,people} of suites){
        const renderFlight=prefix=>{
          const val=key=>captured(form[prefix+flightDirection+key]);
          if(/^no$/i.test(val('FlightUsed')))return '';
          return [val('Airline'),val('FlightNumber'),normalizeFlightTime(val('FlightTime'))||val('FlightTime')].filter(Boolean).join(' · ');
        };
        const main=renderFlight('');
        const entries=unique([captured(form[field]),captured(form[direction==='arrival'?'FlightInDetails':'FlightOutDetails']),main]);
        if(direction==='arrival'){
          const transport=captured(form.TransportMethod), town=captured(form.SelfDriveDeparture), checkIn=captured(form.CheckInTime);
          const arrivalText=travelKey(entries.join(' '));
          const selfDrive=/^self[- ]?driv(?:e|ing)$/i.test(transport);
          const redundant=transport&&(arrivalText.includes(travelKey(transport))||(selfDrive&&/\b(?:self[- ]?driv(?:e|ing)|driving from|driving to)\b/i.test(arrivalText)));
          if(transport&&!redundant)entries.push('Transport: '+transport);
          if(town&&!arrivalText.includes(travelKey(town)))entries.push('Departure town: '+town);
          if(checkIn)entries.push('Check-in: '+checkIn);
        }
        addArrangement(s.name,entries);
        for(const p of people){
          const text=captured(form[p.prefix+field]),flight=renderFlight(p.prefix);
          // Imported guest-level details are often duplicates of the suite.
          // Keep only real additional/different guest-specific arrangements.
          const known=new Set(entries.map(travelKey));
          const details=unique([text,flight]).filter(value=>!known.has(travelKey(value)));
          addArrangement(p.label,details);
        }
      }
      const distinct=[...groups.values()];
      const heading=direction==='arrival'?'Arrival details':'Departure details';
      if(distinct.length===1)section(heading,distinct[0].values);
      else groupedSection(heading,distinct.map(group=>({label:group.labels.join(' & '),values:group.values})));
    }

    // Food allergies belong with diet; the separate medical declaration remains
    // available in the form/client report and is never copied into these notes.
    const flag='HasDiet',detail='DietaryRequirements';
      const notes=people.map(({prefix,label,form})=>{
        const declared=captured(form[prefix+flag]),value=captured(form[prefix+detail]);
        // Retain recorded notes even if a contradictory No was saved later.
        if(value&&!/^(?:none(?: declared)?|no|nil|n\s*\/?\s*a|not applicable)$/i.test(value))return label+' - '+value;
        if(/^yes$/i.test(declared))return label+' - Yes'+(value?' · '+value:'');
        if(/^no$/i.test(declared))return label+' - None declared';
        return value?label+' - '+value:'';
      });
      const allNo=people.length>0&&notes.every((v,i)=>v===people[i].label+' - None declared');
      section('Dietary Notes',allNo?['None declared']:notes);
    section('Bed Configuration',suites.flatMap(({s,form})=>{
      const primary=captured(form.RoomConfiguration)||captured(s.bedConfig);
      const notes=captured(form.RoomConfigurationDetails);
      const result=[];
      if(primary)result.push(s.name+' - '+bedLabel(booking,{...s,bedConfig:primary},{...form,RoomConfiguration:primary}));
      else if((form.Guest3BedConfig||form.Guest4BedConfig))result.push(s.name+' - '+[captured(form.Guest3BedConfig),captured(form.Guest4BedConfig)].filter(Boolean).join(' + '));
      if(notes&&notes!==primary)result.push(s.name+' - '+notes);
      return result;
    }));
    groupedSection('Room list',suites.map(({s,people})=>({
      label:s.name,values:people.map(p=>p.name).filter(Boolean)
    })));
    // The NightsBridge Special Instructions column maps to ReasonsForStayOther.
    // Keep those instructions and actual requests together under the approved heading.
    // Group each real request across all suites and form fields. Keep the
    // original wording, suppress empty/N/A declarations whenever a real request
    // exists, and label only requests belonging to a particular subset of suites.
    const requests=new Map(),noRequests=new Set();
    const noRequest=value=>/^(?:n\s*\/?\s*a|not applicable|none(?: declared)?|nil|no|no (?:special )?requests?(?: or notes)?|nothing(?: else)?)\.?$/i.test(value);
    const requestKey=value=>travelKey(value).replace(/[’‘]/g,"'").replace(/[“”]/g,'"');
    for(const {s,form} of suites){
      for(const field of ['SpecialOccasions','AdditionalInformation','ReasonsForStayOther']){
        const value=captured(form[field]);
        if(!value)continue;
        for(const line of physicalLines(value)){
          const note=captured(line);
          if(!note)continue;
          if(noRequest(note)){noRequests.add(s.name);continue;}
          const key=requestKey(note);
          if(!requests.has(key))requests.set(key,{value:note,suites:new Set()});
          requests.get(key).suites.add(s.name);
        }
      }
    }
    if(requests.size){
      beginSection('Special Requests');
      const scoped=new Map();
      for(const request of requests.values()){
        const labels=suites.map(({s})=>s.name).filter(name=>request.suites.has(name));
        if(labels.length===suites.length){
          lines.push('    • '+request.value);
        }else{
          const key=JSON.stringify(labels);
          if(!scoped.has(key))scoped.set(key,{labels,values:[]});
          scoped.get(key).values.push(request.value);
        }
      }
      for(const group of scoped.values()){
        lines.push('    • '+group.labels.join(' & ')+':');
        lines.push(...group.values.map(value=>'        – '+value));
      }
    }else if(noRequests.size){
      const labels=suites.map(({s})=>s.name).filter(name=>noRequests.has(name));
      if(labels.length===suites.length)section('Special Requests',['N/A']);
      else groupedSection('Special Requests',[{label:labels.join(' & '),values:['N/A']}]);
    }
    return lines.join('\n');
  }


  // Staff-only operational copy templates. The seven-heading standard above
  // is intentionally unchanged and always remains available.
  let opsTemplates=null,opsTemplateRecord=null,opsTemplateEditor=null;
  const ct=()=>window.CopyTemplates;
  const opsBaseFields=[
    ['nbid','Booking reference','booking'],['customerNumber','Client number','booking'],['contactName','Lead guest / contact','booking'],['bookingType','Booking type','booking'],['stage','Booking stage','booking'],['bookingDate','Date of booking','booking'],['lastNight','Last night','booking'],['agentName','Agent / tour operator','booking'],['agentEmail','Agent email','booking'],['contactEmail','Booking contact email','booking'],['extras','Booking extras','booking'],['checkIn','Check-in date','booking'],['checkOut','Check-out date','booking'],
    ['guestNames','Guest Names','booking'],['arrival','Arrival details','suite'],['departure','Departure details','suite'],['dietary','Dietary Notes','guest'],['medical','Medical / allergy notes','guest'],['bed','Bed Configuration','suite'],['roomList','Room list','suite'],['requests','Special Requests','suite'],['occupancy','Guest counts','suite']
  ];
  function opsCatalog(booking,responses){
    const map=new Map(opsBaseFields.map(([key,label,scope])=>[key,{key,label,scope}]));
    const add=(key,label,scope)=>{if(!map.has(key))map.set(key,{key,label,scope})};
    // Use the same field labels as the actual staff guest-information editor.
    for(const suite of booking.suites||[]){
      const response=responses.find(r=>r.suite===suite.name)||{};
      for(const [index,group] of staffGuestFieldGroups(booking,suite,response).entries())for(const field of group.fields){
        if(/^HasGuest/.test(field.key))continue;
        if(index===0)add('s:'+field.key,field.label,'suite');
        else if(/^Guest[1-4]/.test(field.key))add('g:'+field.key.replace(/^Guest[1-4]/,''),field.label,'guest');
      }
    }
    for(const [key,label] of [['Prefix','Guest prefix'],['FirstName','First name'],['Surname','Surname'],['BedConfig','Additional guest bed arrangement']])add('g:'+key,label,'guest');
    for(const [key,label] of [['RoomConfigurationDetails','Additional bedding details'],['FlightInDetails','Legacy inbound flight details'],['FlightOutDetails','Legacy outbound flight details']])add('s:'+key,label,'suite');
    return [...map.values()];
  }
  function opsRecords(booking,responses,key){
    const suites=(booking.suites||[]).map(s=>{const form=responses.find(r=>r.suite===s.name)||{},count=evaluateSuiteCompletion(booking,s,form).guestCount;return {s,form,count}});
    const value=v=>Array.isArray(v)?v.filter(Boolean).join(', '):v==null?'':String(v).trim();
    const names=(form,i)=>staffGuestValue(form,'Guest'+i+'FullName');
    if(key==='guestNames')return [{value:suites.flatMap(({form,count})=>Array.from({length:count},(_,i)=>names(form,i+1))).filter(Boolean).join(', ')}];
    if(opsBaseFields.some(([k,,scope])=>key===k&&scope==='booking'))return [{value:['bookingDate','lastNight','checkIn','checkOut'].includes(key)&&booking[key]?formatDate(booking[key]):booking[key]}];
    return suites.flatMap(({s,form,count})=>{
      const row=(v,guest)=>({suite:s.name,guest,value:v}),people=fn=>Array.from({length:count},(_,i)=>row(fn(i+1),names(form,i+1)||'Guest '+(i+1)));
      if(key.startsWith('s:'))return [row(form[key.slice(2)])];
      if(key.startsWith('g:'))return people(i=>{const k=key.slice(2),v=staffGuestValue(form,'Guest'+i+k);return k==='DOB'&&v?formatDate(v):v});
      if(key==='roomList')return [row(Array.from({length:count},(_,i)=>names(form,i+1)).filter(Boolean).join(', '))];
      if(key==='occupancy')return [row(occupancyLabel(suiteOccupancy(booking,s,form)))];
      if(key==='bed'){const primary=value(form.RoomConfiguration)||value(s.bedConfig);return [row([primary?bedLabel(booking,{...s,bedConfig:primary},{...form,RoomConfiguration:primary}):'',value(form.RoomConfigurationDetails)].filter(Boolean).join('\n'))]}
      if(key==='arrival'||key==='departure'){
        const inbound=key==='arrival',direction=inbound?'Inbound':'Outbound',field=inbound?'ArrivalDetails':'DepartureDetails';
        const flight=/^no$/i.test(value(form[direction+'FlightUsed']))?'':[form[direction+'Airline'],form[direction+'FlightNumber'],form[direction+'FlightTime']].map(value).filter(Boolean).join(' · ');
        const shared=[form[field],form[inbound?'FlightInDetails':'FlightOutDetails'],flight,...(inbound?[form.TransportMethod,form.SelfDriveDeparture,form.CheckInTime]:[])].map(value).filter(Boolean);
        const separate=Array.from({length:count},(_,i)=>{const v=value(form['Guest'+(i+1)+field]);return v?(names(form,i+1)||'Guest '+(i+1))+': '+v:''}).filter(Boolean);
        return [row([...new Set([...shared,...separate])].join('\n'))];
      }
      if(key==='requests')return [...new Set(['SpecialOccasions','AdditionalInformation','ReasonsForStayOther'].map(k=>value(form[k])).filter(Boolean))].map(v=>row(v));
      if(key==='dietary'||key==='medical')return people(i=>{const prefix='Guest'+i,decl=value(form[prefix+(key==='dietary'?'HasDiet':'HasMed')]),note=value(form[prefix+(key==='dietary'?'DietaryRequirements':'MedicalConditions')]);return note&&!/^(?:none(?: declared)?|no|nil|n\s*\/?\s*a|not applicable)$/i.test(note)?note:/^no$/i.test(decl)?'None declared':/^yes$/i.test(decl)?'Yes':note});
      return [];
    });
  }
  async function fetchOpsTemplates(){
    if(!DataStore.db){if(!DataStore.isLocalDevelopment())throw Error('Template service unavailable.');return {config:ct().config(JSON.parse(localStorage.getItem('kishindo_copy_templates')||'null')),version:0}}
    const {data,error}=await DataStore.db.from('copy_template_settings').select('config,version').eq('id',1).single();
    if(error||!data)throw Error('Copy templates could not be loaded.');
    return {config:ct().config(data.config),version:data.version};
  }
  function closeOpsEditor(){opsTemplateEditor?.remove();opsTemplateEditor=null}
  function clearOpsTemplates(){closeOpsEditor();opsTemplates=null;opsTemplateRecord=null;const host=document.getElementById('opsTemplateControls');if(host)host.textContent=''}
  function paintOpsTemplate(id){
    const r=opsTemplateRecord;if(!r)return;
    const t=ct().selected(opsTemplates?.config,id);
    const text=t?ct().format(t,k=>opsRecords(r.booking,r.responses,k),opsCatalog(r.booking,r.responses),(r.booking.suites||[]).map(s=>s.name)):buildOperationsSummary(r.booking,r.responses);
    document.getElementById('opsSummaryOutput').innerHTML=operationsSummaryMarkup(text);
  }
  function showOpsControls(){
    const host=document.getElementById('opsTemplateControls');if(!host||!opsTemplateRecord)return;
    if(!opsTemplates){host.innerHTML='<span role="status">Custom templates unavailable. Standard notes are shown.</span> <button type="button" class="ct-button" data-ct-retry>Retry</button>';host.querySelector('[data-ct-retry]').onclick=()=>openBookingDetail(opsTemplateRecord.booking.nbid,'none');return}
    host.innerHTML='<label>Copy template<select aria-label="Copy template">'+ct().options(opsTemplates.config,null,'Standard NightsBridge notes')+'</select></label>'+(isStaffAdmin()?'<button type="button" class="ct-button" data-ct-manage>Manage templates</button>':'');
    host.querySelector('select').onchange=e=>paintOpsTemplate(e.target.value);
    const manage=host.querySelector('[data-ct-manage]');if(manage)manage.onclick=manageOpsTemplates;
    paintOpsTemplate(null);
  }
  function manageOpsTemplates(){
    if(!isStaffAdmin()||!opsTemplates||!opsTemplateRecord)return;
    const r=opsTemplateRecord,version=opsTemplates.version;
    closeOpsEditor();const host=document.createElement('div');host.className='ct-dialog';host.setAttribute('role','dialog');host.setAttribute('aria-label','Copy and paste templates');document.body.append(host);opsTemplateEditor=host;
    ct().mount(host,{initial:opsTemplates.config,catalog:opsCatalog(r.booking,r.responses),starterKeys:['guestNames','arrival','departure','dietary','bed','roomList','requests'],standardName:'Standard NightsBridge notes',close:closeOpsEditor,save:async config=>{
      if(!isStaffAdmin()||opsTemplateRecord!==r)throw Error('Your access or reservation changed.');
      if(DataStore.db){
        const {data,error}=await DataStore.db.from('copy_template_settings').update({config,version:version+1}).eq('id',1).eq('version',version).select('config,version').maybeSingle();
        if(error)throw Error('Could not save templates. Please retry.');
        if(!data)throw Error('Templates changed in another session. Close and reopen the reservation, then try again.');
        if(opsTemplateRecord!==r||!isStaffAdmin())return;
        opsTemplates={config:ct().config(data.config),version:data.version};
      }else if(DataStore.isLocalDevelopment()){localStorage.setItem('kishindo_copy_templates',JSON.stringify(config));opsTemplates={config,version:version+1}}
      else throw Error('Template service unavailable.');
      showOpsControls();
    }});
  }

  // Keep literal newline separators in the DOM: copyOpsSummary reads textContent.
  // Individual rows have hanging indents so soft wraps stay under their own text.
  function operationsSummaryMarkup(text) {
    return text.split('\n').map(line=>{
      if(!line)return '<span class="ops-summary-line" style="min-height:0.75em"></span>';
      if(line.startsWith('        – '))return `<span class="ops-summary-line is-detail" style="padding-inline-start:10ch;text-indent:-10ch">${escapeImportHtml(line)}</span>`;
      return `<span class="ops-summary-line${line.startsWith('    • ')?' is-detail':''}">${escapeImportHtml(line)}</span>`;
    }).join('\n');
  }

  function kishindoToday(now = new Date()) {
    const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Johannesburg',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
    const part=type=>parts.find(p=>p.type===type)?.value;
    return `${part('year')}-${part('month')}-${part('day')}`;
  }
  function shiftPaymentDate(date, days) {
    if(!date)return '';
    return new Date(new Date(date+'T00:00:00Z').getTime()+days*86400000).toISOString().slice(0,10);
  }
  function knownBookingDate(booking) {
    // An import timestamp is not necessarily the original reservation date.
    return strictImportDate(booking.bookingDate) || (!booking.importedBy ? strictImportDate(booking.createdAt) : '');
  }
  function paymentDates(booking, today = kishindoToday()) {
    const booked=knownBookingDate(booking)||today;
    const balanceDue=shiftPaymentDate(strictImportDate(booking.checkIn),-45);
    const normalDeposit=shiftPaymentDate(booked,14);
    const fullPaymentOnly=Boolean(balanceDue && (balanceDue<=normalDeposit || balanceDue<=today));
    return {booked,balanceDue,normalDeposit,fullPaymentOnly,depositDue:fullPaymentOnly?'':normalDeposit,today};
  }
  function paymentDueLabel(date,today) {
    if(!date)return 'TBC';
    if(date<today)return `Immediately (${formatDate(date)} deadline has passed)`;
    if(date===today)return `${formatDate(date)} (today)`;
    return formatDate(date);
  }
  // Do not copy old stored placeholder dates into a guest-facing email.
  function provisionalPaymentSchedule(booking,today=kishindoToday()) {
    const dates=paymentDates(booking,today);
    const lines=['PAYMENT SCHEDULE','━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━'];
    if(dates.fullPaymentOnly) {
      lines.push(`  Full Payment (100%) Due:  ${paymentDueLabel(dates.balanceDue,today)}`);
      lines.push('  Full payment is required because the 45-day balance deadline '+(dates.balanceDue<=today?'has been reached or passed.':'falls on or before the normal deposit deadline.'));
    } else {
      lines.push(`  Deposit (25%) Due:  ${paymentDueLabel(dates.depositDue,today)}  (14 days from date of booking)`);
      lines.push(`  Final Balance (75%) Due:  ${paymentDueLabel(dates.balanceDue,today)}  (45 days prior to arrival)`);
    }
    return lines.join('\n')+'\n\nPlease refer to the attached proforma invoice for full pricing and payment instructions.\n'+(dates.fullPaymentOnly?'This reservation will remain provisional until full payment has been received.':'This reservation will remain provisional until the deposit has been received.');
  }

  function updateEmailPreview(booking, stage) {
    if (!['provisional', 'pre', 'confirmed', 'post', 'outstanding', 'paid', 'ready', 'cancelled'].includes(stage)) stage = 'provisional';
    const isAgent = booking.bookingType === 'Agent';
    const hostUrl = new URL('/', window.location.origin).href;
    const recipientName = isAgent ? (booking.agentName || booking.contactName) : booking.contactName;
    if (stage === 'cancelled') {
      // Cancellation emails must not invite the guest to complete their form or
      // imply that payment/refunds have been settled.
      document.getElementById('emailPreviewOutput').textContent = `Dear ${recipientName},

This is to confirm that ${isAgent ? "your guests' reservation" : "your reservation"} at Kishindo Conservation Reserve has been cancelled.

RESERVATION CANCELLED
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  NBID:               ${booking.nbid}
  Arrival date:       ${formatDate(booking.checkIn)}
  Departure date:     ${formatDate(booking.checkOut)}

Please contact Reservations if you have any questions about the cancellation.

Warm wishes,

Carryn
Reservations | Kishindo Conservation Reserve
reservations@kishindowild.com | +27 66 290 8424
https://kishindowild.com/`;
      return;
    }

    let greeting = '';
    let statusTitle = '';
    let paymentSchedule = '';
    const deadlines=paymentDates(booking);

    const suitePins = (booking.suites || []).map(s => `  ${s.name} — PIN:  ${s.pin}`).join('\n');
    const roomsList = (booking.suites || []).map(s => s.name).join(', ');
    const bedConfigs = (booking.suites || []).map(s => `${s.name} (${bedLabel(booking,s,State.staffResponseCache?.get(exportPairKey(booking.nbid,s.name))||{})})`).join(', ');

    if (stage === 'provisional' || stage === 'pre') {
      greeting = isAgent
        ? `Dear ${recipientName},\n\nThank you for your enquiry. We currently have availability for the requested dates and I have placed the following provisional reservation on hold for your guests:`
        : `Dear ${recipientName},\n\nThank you for choosing Kishindo Conservation Reserve. We are delighted to confirm that your provisional wilderness reservation is on hold as per the following details:`;
      statusTitle = 'PROVISIONAL RESERVATION DETAILS (AWAITING DEPOSIT)';
      paymentSchedule = provisionalPaymentSchedule(booking,deadlines.today);
    } else if (stage === 'confirmed' || stage === 'post') {
      greeting = isAgent
        ? `Dear ${recipientName},\n\nThank you — we have safely received the deposit. I am delighted to confirm that the reservation for your guests at Kishindo Conservation Reserve is now fully confirmed:`
        : `Dear ${recipientName},\n\nThank you — we have safely received your deposit. Your stay at Kishindo Conservation Reserve is now officially confirmed:`;
      statusTitle = 'CONFIRMED RESERVATION DETAILS (DEPOSIT RECEIVED)';
      paymentSchedule = `BALANCE SCHEDULE
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  Deposit Status:     RECEIVED & CONFIRMED
  Final Balance Due:  ${paymentDueLabel(deadlines.balanceDue,deadlines.today)}  (due 45 days prior to arrival)

Please refer to your proforma invoice for settlement balance and payment details.`;
    } else if (stage === 'outstanding') {
      greeting = isAgent
        ? `Dear ${recipientName},\n\nThe balance for your guests' reservation at Kishindo Conservation Reserve is still outstanding. Please refer to the payment details below:`
        : `Dear ${recipientName},\n\nWe look forward to welcoming you to Kishindo Conservation Reserve. Your reservation has an outstanding balance. Please refer to the payment details below:`;
      statusTitle = 'RESERVATION DETAILS — OUTSTANDING BALANCE';
      paymentSchedule = `BALANCE SCHEDULE
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  Account Status:     OUTSTANDING BALANCE
  Final Balance Due:  ${paymentDueLabel(deadlines.balanceDue,deadlines.today)}

Please refer to the latest invoice for the amount outstanding and payment instructions.`;
    } else { // Fully paid
      greeting = isAgent
        ? `Dear ${recipientName},\n\nThank you. Full payment for your guests' reservation has been received. We look forward to welcoming them to Kishindo Conservation Reserve:`
        : `Dear ${recipientName},\n\nThank you. Full payment for your reservation has been received. We look forward to welcoming you to Kishindo Conservation Reserve:`;
      statusTitle = 'RESERVATION DETAILS — FULLY PAID';
      paymentSchedule = `PAYMENT STATUS
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  Account Status:     FULLY PAID
  Arrival Date:       ${formatDate(booking.checkIn)} (strictly 14h00)`;
    }

    const emailBody = `${greeting}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
${statusTitle}
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  NBID:               ${booking.nbid}
${isAgent ? `  Agency / Operator:  ${booking.agentName || 'Agent Direct'}\n  Agent Email:        ${booking.agentEmail || 'On file'}\n  Lead Guest:         ${booking.contactName}\n` : `  Lead Guest:         ${booking.contactName}\n  Guest Email:        ${booking.contactEmail || 'On file'}\n`}  Arrival date:       ${formatDate(booking.checkIn)}
  Departure date:     ${formatDate(booking.checkOut)}
  Nights:             ${booking.nights}
  Guests:             ${occupancyLabel(bookingOccupancy(booking))}
  Rooms:              ${roomsList}
  Bed configuration:  ${bedConfigs}
  Extras:             ${booking.extras || 'Conservation levies'}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
${paymentSchedule}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
GUEST PRE-ARRIVAL PORTAL
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
To ensure our chefs, private guides, and trackers have every comfort tailored for ${isAgent ? 'your guests' : 'your arrival'} ahead of time, kindly complete the pre-arrival information form:

  Guest Portal: ${hostUrl}

${suitePins}

Each PIN is private to the suite. The form takes only a few minutes and may be amended at any time prior to arrival.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
CRITICAL ARRIVAL NOTICE — BEFORE LEAVING PHILIPPOLIS
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
! IMPORTANT: Please call the Canyon Lodge Manager at Kishindo on +27 66 290 8424 before leaving Philippolis. You will lose cell reception along the way, and our team will arrange to meet you at the main gate.

Check-in: strictly 14h00
Check-out: strictly 10h00

Warmest safari wishes,

Carryn
Reservations | Kishindo Conservation Reserve
reservations@kishindowild.com | +27 66 290 8424
https://kishindowild.com/`;

    document.getElementById('emailPreviewOutput').textContent = emailBody;
  }

  function renderRoomingDetailCards(booking, responses) {
    const container = document.getElementById('roomingDetailsContainer');
    container.innerHTML = (booking.suites || []).map(s => {
      const saved = responses.find(r=>r.suite===s.name);
      const resp = saved || {};
      const completion = evaluateSuiteCompletion(booking,s,saved);
      const guestChips = [];
      const dietList = [];
      const medList = [];

      [1, 2, 3, 4].forEach(i => {
        const name = resp[`Guest${i}FullName`];
        const guestType = resp[`Guest${i}Type`];
        const nat = resp[`Guest${i}Nationality`];
        const dob = resp[`Guest${i}DOB`];
        const diet = resp[`Guest${i}DietaryRequirements`];
        const med = resp[`Guest${i}MedicalConditions`];
        if (name || guestType || nat) {
          const meta = [nat, dob ? `DOB: ${dob}` : ''].filter(Boolean).join(' · ');
          guestChips.push(`${guestType ? `${guestType} ` : ''}Guest ${i}: ${name || 'TBC'}${meta ? ` (${meta})` : ''}`);
        }
        if (diet && diet !== 'None') dietList.push(`${name || `Guest ${i}`}: ${diet}`);
        if (med && med !== 'None') medList.push(`${name || `Guest ${i}`}: ${med}`);
      });

      const guestsSummary = guestChips.length ? guestChips.map(escapeImportHtml).join(' &nbsp;|&nbsp; ') : 'Not submitted yet';
      const contactLine = [resp.PrimaryEmail, resp.GuestContactNumbers].filter(Boolean).join(' · ');

      return `
        <div class="card-white" style="margin-bottom:16px;">
          <div class="banner-card" style="display:flex;justify-content:space-between;">
            <span>${escapeImportHtml(s.name)} — Bed: ${escapeImportHtml(bedLabel(booking,s,resp))}</span>
            <span>PIN: <strong>${escapeImportHtml(s.pin)}</strong></span>
          </div>
          <div class="card-body">
            <p><strong>Form status:</strong> ${completion.status}${completion.outstanding.length?` · ${completion.outstanding.length} outstanding`:''}</p>
            ${completion.outstanding.length?`<details style="margin:8px 0 14px;"><summary style="font-weight:600;color:var(--brand-ochre);cursor:pointer;">Outstanding mandatory information</summary><ul style="font-size:13px;margin:8px 0 0 20px;">${completion.outstanding.map(item=>`<li>${escapeImportHtml(item.label)}</li>`).join('')}</ul></details>`:''}
            <p><strong>Occupancy:</strong> ${escapeImportHtml(occupancyLabel(suiteOccupancy(booking,s,resp)))}</p>
            <p><strong>Guests:</strong> ${guestsSummary}</p>
            ${contactLine ? `<p><strong>Guest Contact:</strong> ${escapeImportHtml(contactLine)}</p>` : ''}
            <p><strong>Dietary:</strong> ${dietList.length ? escapeImportHtml(dietList.join('; ')) : (Array.from({length:completion.guestCount},(_,i)=>resp[`Guest${i+1}HasDiet`]).every(v=>v==='No') ? 'None declared' : 'Not yet confirmed')}</p>
            <p><strong>Medical:</strong> ${medList.length ? escapeImportHtml(medList.join('; ')) : (Array.from({length:completion.guestCount},(_,i)=>resp[`Guest${i+1}HasMed`]).every(v=>v==='No') ? 'None declared' : 'Not yet confirmed')}</p>
            <p><strong>Special Requests:</strong> ${escapeImportHtml(resp.SpecialOccasions || resp.AdditionalInformation || 'None')}</p>
            <p><strong>Other specific interests:</strong> ${escapeImportHtml(resp.ReasonsForStayOther || 'None')}</p>
            <p><strong>Travel Mode:</strong> ${escapeImportHtml(Array.isArray(resp.TransportMethod) ? resp.TransportMethod.join(', ') : (resp.TransportMethod || 'TBC'))}</p>
            <p><strong>Arrival information:</strong> ${escapeImportHtml(travelInformation(resp, 'arrival') || 'TBC')}</p>
            <p><strong>Departure information:</strong> ${escapeImportHtml(travelInformation(resp, 'departure') || 'TBC')}</p>
            ${FLIGHT_DIRECTIONS.map(direction=>`<p><strong>${direction} flight:</strong> ${escapeImportHtml(flightReportLines(resp,direction,completion.guestCount).join('; '))}</p>`).join('')}
            <p><strong>Insurance:</strong> ${escapeImportHtml(resp.InsuranceDetails || 'TBC')}</p>
            ${resp.RoomConfigurationDetails ? `<p><strong>Imported bed information:</strong> ${escapeImportHtml(resp.RoomConfigurationDetails)}</p>` : ''}
          </div>
        </div>
      `;
    }).join('');
  }

  // ── 9. Export & Download Utilities (Row Per Individual Guest) ──
  async function downloadCSV() {
    const bookings = await DataStore.getBookings();
    const rows = [
      [
        'NBID',
        'Customer_Number',
        'Booking_Stage',
        'Booking_Type',
        'Lead_Contact_Name',
        'Contact_Email',
        'Check_In_Date',
        'Check_Out_Date',
        'Nights',
        'Suite_Name',
        'Suite_PIN',
        'Bed_Configuration',
        'Guest_Number',
        'Guest_Type',
        'Guest_Full_Name',
        'Guest_DOB',
        'Guest_Nationality',
        'Visited_Before',
        'Visit_Year',
        'Dietary_Requirements',
        'Medical_Conditions_Allergies',
        'Reasons_For_Stay',
        'Special_Occasions_Celebrations',
        'Transport_Method',
        'Self_Drive_Departure_City',
        'Check_In_Time',
        'Guest_Contact_Numbers',
        'Emergency_Contact',
        'Travel_Insurance',
        'Additional_Notes',
        'How_Did_You_Hear',
        'Form_Status', 'Guest_Prefix', 'Guest_First_Name', 'Guest_Surname', 'Arrival_Information', 'Departure_Information', 'Guest_Insurance_Information', 'Last_Night', 'Other_Specific_Interests', ...FLIGHT_EXPORT_LABELS
      ]
    ];

    for (const b of bookings) {
      for (const s of (b.suites || [])) {
        const resp = await DataStore.getResponse(b.nbid, s.name) || {};
        
        // Loop through each possible guest in the suite (up to 4)
        let guestCountFound = 0;
        for (let i = 1; i <= 4; i++) {
          const gName = resp[`Guest${i}FullName`];
          const guestType = resp[`Guest${i}Type`];
          if (gName || guestType || (i === 1 && s.status === 'Complete')) {
            guestCountFound++;
            rows.push([
              b.nbid,
              b.customerNumber || '',
              normalizeBookingStage(b.stage),
              b.bookingType,
              b.contactName,
              b.contactEmail,
              b.checkIn,
              b.checkOut,
              b.nights,
              s.name,
              s.pin,
              s.bedConfig,
              `Guest ${i}`,
              guestType || '',
              gName || 'Pending Submission',
              resp[`Guest${i}DOB`] || '',
              resp[`Guest${i}Nationality`] || '',
              resp[`Guest${i}VisitedBefore`] || '',
              resp[`Guest${i}VisitYear`] || '',
              resp.HasDietaryPreferences === 'Yes' ? (resp[`Guest${i}DietaryRequirements`] || 'None') : 'None declared',
              resp.HasMedicalConditions === 'Yes' ? (resp[`Guest${i}MedicalConditions`] || 'None') : 'None declared',
              Array.isArray(resp.ReasonsForStay) ? resp.ReasonsForStay.join('; ') : (resp.ReasonsForStay || ''),
              resp.SpecialOccasions || '',
              Array.isArray(resp.TransportMethod) ? resp.TransportMethod.join('; ') : (resp.TransportMethod || ''),
              resp.SelfDriveDeparture || '',
              resp.CheckInTime || '',
              resp.GuestContactNumbers || '',
              resp.EmergencyContactDetails || '',
              resp.InsuranceDetails || '',
              resp.AdditionalInformation || '',
              resp.HowDidYouHear || '',
              resp.Status || s.status, ...Object.values(namePartsForResponse(resp, i)), travelInformation(resp, "arrival", i), travelInformation(resp, "departure", i), resp[`Guest${i}InsuranceDetails`] || resp.InsuranceDetails || '', b.lastNight || '', resp.ReasonsForStayOther || '', ...FLIGHT_KEYS.map(key=>resp[key]??'')
            ]);
          }
        }

        // If no guest submitted yet, provide at least one suite placeholder row
        if (guestCountFound === 0) {
          rows.push([
            b.nbid,
            b.customerNumber || '',
            normalizeBookingStage(b.stage),
            b.bookingType,
            b.contactName,
            b.contactEmail,
            b.checkIn,
            b.checkOut,
            b.nights,
            s.name,
            s.pin,
            s.bedConfig,
            'Guest 1',
            '',
            'Pending Submission',
            '', '', '', '', 'None declared', 'None declared',
            '', '', '', '', '', '', '', '', '', '',
            s.status, '', '', '', '', '', '', b.lastNight || '', resp.ReasonsForStayOther || '', ...FLIGHT_KEYS.map(key=>resp[key]??'')
          ]);
        }
      }
    }

    const csvContent = 'data:text/csv;charset=utf-8,' + rows.map(e => e.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `Kishindo_Guest_Report_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  // All exports use the same read-only data snapshot. Known form fields appear
  // even when every response is blank, and custom/legacy keys are discovered
  // from the stored records instead of being silently dropped by a fixed list.
  const EXPORT_BOOKING_KEYS = [
    'nbid','customerNumber','bookingType','stage','contactName','contactPrefix','contactFirstName','contactSurname','contactEmail',
    'agentName','agentEmail','bookingDate','checkIn','lastNight','checkOut','nights','guestCount','extras','depositDue','balanceDue','notes',
    'createdAt','createdBy','importedBy','updatedAt','updatedBy','cancelledAt','cancelledBy','restoredBy','auditLog'
  ];
  const EXPORT_SUITE_KEYS = ['name','pin','guestCount','adultCount','childCount','bedConfig','extraBedCount','status'];
  const EXPORT_GUEST_KEYS = ['Prefix','FirstName','Surname','FullName','CustomerNumber','Type','DOB','Nationality','VisitedBefore','VisitYear',
    'HasDiet','DietaryRequirements','HasMed','MedicalConditions','BedConfig','InsuranceDetails','ArrivalDetails','DepartureDetails',...FLIGHT_KEYS];
  const EXPORT_FORM_KEYS = ['nbid','suite','Status','updatedAt','CustomerNumber','PrimaryEmail','BookingAgency','CheckInDate','CheckOutDate',
    'HasGuest2','HasGuest3','HasGuest4','RoomConfiguration','RoomConfigurationDetails','HasDietaryPreferences','HasMedicalConditions',
    'ReasonsForStay','ReasonsForStayOther','SpecialOccasions','TransportMethod','SelfDriveDeparture','CheckInTime','ArrivalDetails',
    'DepartureDetails','GuestContactNumbers','EmergencyContactDetails','InsuranceDetails','AdditionalInformation','HowDidYouHear',...FLIGHT_KEYS];
  const exportKeys = (known, records, exclude = () => false) => [...new Set([
    ...known, ...records.flatMap(record => Object.keys(record || {})).sort()
  ])].filter(key => !exclude(key));
  const exportCells = (keys, record) => keys.map(key => Object.prototype.hasOwnProperty.call(record || {},key) ? record[key] : null);
  const exportLabels = (prefix, keys) => keys.map(key => prefix + ' / ' + key);
  const exportPairKey = (nbid,suite) => JSON.stringify([String(nbid),String(suite)]);

  function exportLastNight(booking) {
    if (booking.lastNight) return booking.lastNight;
    const checkout = strictImportDate(booking.checkOut);
    return checkout ? new Date(Date.parse(checkout+'T00:00:00Z')-86400000).toISOString().slice(0,10) : null;
  }

  function buildFullExport(snapshot) {
    const rawBookings = snapshot.bookings || [];
    const rawResponses = snapshot.responses || [];
    const rawBookingById = new Map(rawBookings.map(row => [String(row.nbid),row]));
    const bookings = sortBookingsForDashboard(rawBookings.map(row => ({...row.booking_data,nbid:String(row.nbid)})));
    const responsesByPair = new Map(rawResponses.map(row => [exportPairKey(row.nbid,row.suite),row]));
    const records = [];
    const allocated = new Set();
    for (const booking of bookings) for (const suite of booking.suites || []) {
      const key = exportPairKey(booking.nbid,suite.name);
      allocated.add(key);
      records.push({booking,suite,responseRow:responsesByPair.get(key),allocated:true});
    }
    // Preserve old response records even if the suite was later removed.
    for (const row of rawResponses) if (!allocated.has(exportPairKey(row.nbid,row.suite))) {
      const booking = bookings.find(b => String(b.nbid) === String(row.nbid)) || {nbid:String(row.nbid)};
      records.push({booking,suite:{name:row.suite},responseRow:row,allocated:false});
    }
    const bookingKeys = exportKeys(EXPORT_BOOKING_KEYS,bookings,key=>key==='suites');
    const suiteKeys = exportKeys(EXPORT_SUITE_KEYS,records.map(r=>r.suite));
    const formRecords = rawResponses.map(row=>row.response_data || {});
    const numberedKeys = [1,2,3,4].flatMap(i=>EXPORT_GUEST_KEYS.map(key=>`Guest${i}${key}`));
    const formKeys = exportKeys([...EXPORT_FORM_KEYS,...numberedKeys],formRecords);
    const isGuestKey = key => /^Guest[1-4][A-Za-z]/.test(key);
    const sharedKeys = formKeys.filter(key=>!isGuestKey(key));
    const guestKeys = [...new Set([...EXPORT_GUEST_KEYS,...formKeys.filter(isGuestKey).map(key=>key.replace(/^Guest[1-4]/,''))])];
    const bookingColumns = ['NBID','Booking Stage','Check-In Date','Last Night','Check-Out Date','Guest Count','Allocated Suites','Suite PINs',
      'Database PIN Prefix','Database Check-In','Database Booking Updated At',...exportLabels('Booking',bookingKeys)];
    const bookingRows = bookings.map(booking=>{
      const db = rawBookingById.get(String(booking.nbid)) || {};
      return [String(booking.nbid),normalizeBookingStage(booking.stage),booking.checkIn??null,exportLastNight(booking),booking.checkOut??null,booking.guestCount??null,
        (booking.suites||[]).map(s=>s.name),(booking.suites||[]).map(s=>({suite:s.name,pin:s.pin??null})),
        db.pin_prefix??null,db.check_in??null,db.updated_at??null,...exportCells(bookingKeys,booking)];
    });
    const commonColumns = ['NBID','Booking Stage','Suite Name','Suite PIN','Suite Allocated','Suite Form Status','Outstanding Mandatory Fields','Stored Suite Status','Stored Response Status','Response Updated At',
      'Check-In Date','Last Night','Check-Out Date','Allocated Guest Count'];
    const commonRow = ({booking,suite,responseRow,allocated}) => {
      const completion=evaluateSuiteCompletion(booking,suite,responseRow?.response_data||null);
      return [String(booking.nbid),normalizeBookingStage(booking.stage),suite.name,suite.pin??null,allocated,completion.status,
        completion.outstanding.map(item=>item.label),suite.status??null,responseRow?.status??null,responseRow?.updated_at??null,booking.checkIn??null,exportLastNight(booking),booking.checkOut??null,suite.guestCount??null];
    };
    const suiteColumns = [...commonColumns,...exportLabels('Booking',bookingKeys),...exportLabels('Suite',suiteKeys),...exportLabels('Form',formKeys)];
    const suiteRows = records.map(record=>[
      ...commonRow(record),...exportCells(bookingKeys,record.booking),...exportCells(suiteKeys,record.suite),...exportCells(formKeys,record.responseRow?.response_data || {})
    ]);
    const guestColumns = [...commonColumns,'Guest Number','Guest Prefix','Guest First Name','Guest Surname','Guest Full Name','Guest Type','Nationality','Date of Birth','Guest Slot Has Saved Data','Primary Email','Bed Configuration',
      'Dietary Requirements','Medical / Allergy Information','Arrival Information','Departure Information','Insurance Information','Other Specific Interests',...FLIGHT_EXPORT_LABELS,
      ...exportLabels('Booking',bookingKeys),...exportLabels('Suite',suiteKeys),...exportLabels('Guest',guestKeys),...exportLabels('Form',sharedKeys)];
    const guestRows = [];
    const individual = [[],[],[],[]];
    for (const record of records) {
      const {booking,suite,responseRow,allocated:roomAllocated}=record;
      const form = responseRow?.response_data || {};
      const expected = roomAllocated ? getSuiteGuestCount(booking,suite.name) : 0;
      for (let i=1;i<=4;i++) {
        const guest = Object.fromEntries(guestKeys.filter(key=>Object.prototype.hasOwnProperty.call(form,`Guest${i}${key}`)).map(key=>[key,form[`Guest${i}${key}`]]));
        const hasSavedData = Object.values(guest).some(v=>v!==null && v!==undefined && v!=='');
        if (i>expected && !hasSavedData && form[`HasGuest${i}`]!=='Yes' && !(i===1 && responseRow)) continue;
        const name = namePartsForResponse(form,i);
        const row = [
          ...commonRow(record),i,name.prefix||null,name.firstName||null,name.surname||null,guest.FullName??null,guest.Type??null,guest.Nationality??null,guest.DOB??null,hasSavedData,form.PrimaryEmail??null,form.RoomConfiguration??suite.bedConfig??null,
          guest.DietaryRequirements??(guest.HasDiet==='No'?'None declared':null),guest.MedicalConditions??(guest.HasMed==='No'?'None declared':null),
          travelInformation(form,'arrival',i)||null,travelInformation(form,'departure',i)||null,guest.InsuranceDetails??form.InsuranceDetails??null,form.ReasonsForStayOther??null,...FLIGHT_KEYS.map(key=>form[key]??null),
          ...exportCells(bookingKeys,booking),...exportCells(suiteKeys,suite),...exportCells(guestKeys,guest),...exportCells(sharedKeys,form)
        ];
        guestRows.push(row);individual[i-1].push(row);
      }
    }
    const tables = [
      {name:'Reservations Overview',columns:bookingColumns,rows:bookingRows},
      {name:'Suites & All Form Fields',columns:suiteColumns,rows:suiteRows},
      {name:'Consolidated Register',columns:guestColumns,rows:guestRows},
      ...individual.map((rows,index)=>({name:`Guest ${index+1}`,columns:guestColumns,rows}))
    ];
    // Keep the established backup format for the existing restore script.
    const backup = {
      bookings:rawBookings.map(row=>row.booking_data),
      responses:Object.fromEntries(rawResponses.map(row=>[`${row.nbid}_${row.suite}`,{
        ...row.response_data,nbid:row.response_data?.nbid??String(row.nbid),suite:row.response_data?.suite??row.suite,
        Status:row.response_data?.Status??row.status,updatedAt:row.response_data?.updatedAt??row.updated_at
      }])),
      exportedAt:new Date().toISOString(),
      tables
    };
    return {backup,tables};
  }

  function exportStatus(message, error = false) {
    const status = document.getElementById('exportStatus');
    if (status) {
      status.hidden = !message;
      status.textContent = message;
      status.style.color = error ? 'var(--error-rust)' : 'var(--charcoal-dark)';
    }
  }

  async function runFullExport(format) {
    if (State.exportInProgress) return;
    State.exportInProgress = true;
    const buttons = ['exportExcelBtn','exportJsonBtn'].map(id=>document.getElementById(id)).filter(Boolean);
    for (const button of buttons) button.disabled = true;
    exportStatus('Reading all booking, suite and guest fields…');
    try {
      if (State.clearInProgress || State.importInProgress) throw new Error('Wait for the current booking operation to finish, then export.');
      const snapshot = await DataStore.getExportSnapshot();
      const {backup,tables} = buildFullExport(snapshot);
      const date = new Date().toISOString().slice(0,10);
      if (format === 'json') {
        const blob = new Blob([JSON.stringify(backup,null,2)],{type:'application/json;charset=utf-8'});
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        try {
          anchor.href=url;anchor.download=`Kishindo_Backup_${date}.json`;
          document.body.appendChild(anchor);anchor.click();
        } finally {anchor.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
      } else {
        if (typeof XLSX === 'undefined') throw new Error('The Excel export library did not load. Refresh this page or use Export JSON instead.');
        const wb = createFullExportWorkbook(tables,XLSX);
        XLSX.writeFile(wb,`Kishindo_Guest_Database_${date}.xlsx`);
      }
      exportStatus(`${format==='json'?'JSON':'Excel'} export prepared: ${snapshot.bookings.length} reservation(s), ${snapshot.responses.length} guest form record(s).`);
    } catch (error) {
      exportStatus(`Export failed: ${error?.message || 'Database or download error.'}`,true);
      alert(`Export failed: ${error?.message || 'Database or download error.'}`);
    } finally {
      State.exportInProgress=false;
      for (const button of buttons) button.disabled=false;
    }
  }

  async function downloadJSON() { return runFullExport('json'); }

  function createFullExportWorkbook(tables, xlsx) {
    const wb = xlsx.utils.book_new();
    const longValues = [['Sheet','Excel Row','Field','Part','Full Value (Part)']];
    for (const table of tables) {
      const rows = table.rows.map((row,rowIdx)=>row.map((value,colIdx)=>{
        if (value===null || value===undefined) return '';
        if (typeof value==='object') value=JSON.stringify(value);
        // Excel limits one cell to 32,767 characters. Store all parts in a
        // separate sheet rather than dropping or truncating long notes/JSON.
        if (typeof value==='string' && value.length>30000) {
          for (let offset=0;offset<value.length;offset+=30000) longValues.push([table.name,rowIdx+2,table.columns[colIdx],Math.floor(offset/30000)+1,value.slice(offset,offset+30000)]);
          return '[See Long Values sheet]';
        }
        return value;
      }));
      const sheet = xlsx.utils.aoa_to_sheet([table.columns,...rows]);
      if (sheet['!ref']) sheet['!autofilter']={ref:sheet['!ref']};
      sheet['!cols']=table.columns.map(label=>({wch:Math.max(14,Math.min(34,label.length+2))}));
      xlsx.utils.book_append_sheet(wb,sheet,table.name);
    }
    if (longValues.length>1) {
      const sheet=xlsx.utils.aoa_to_sheet(longValues);
      sheet['!cols']=[{wch:30},{wch:12},{wch:35},{wch:10},{wch:70}];
      if(sheet['!ref'])sheet['!autofilter']={ref:sheet['!ref']};
      xlsx.utils.book_append_sheet(wb,sheet,'Long Values');
    }
    return wb;
  }

  function printDocument() {
    window.print();
  }

  function copyTextToClipboard(text, successMsg) {
    navigator.clipboard.writeText(text).then(() => {
      alert(successMsg || 'Copied to clipboard');
    }).catch(() => {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      alert(successMsg || 'Copied to clipboard');
    });
  }

  // ── Helper: Format Dates ──
  function formatDate(dStr) {
    if (!dStr) return '';
    try {
      const d = new Date(dStr);
      return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    } catch(e) { return dStr; }
  }

  // Authentication is restored from the SDK session, then verified with Auth
  // and the authoritative staff role. No password or trusted role is persisted.
  function applyStaffIdentity(email,role,displayName) {
    const app=window.KishindoApp;
    app.currentStaffRole=role;app.currentStaffEmail=email;app.currentStaffName=displayName;
    const rolePill=document.getElementById('staffUserRolePill');
    if(rolePill){rolePill.textContent=displayName+' · '+(role==='admin'?'Admin Role':'Anchor Role');rolePill.className='badge-status '+(role==='admin'?'badge-confirmed':'badge-partial');rolePill.style.display='inline-block';}
    const logoutBtn=document.getElementById('headerLogoutBtn');if(logoutBtn)logoutBtn.style.display='inline-block';
    for(const id of ['importNightsBridgeBtn','manageTeamBtn','clearAllBookingsBtn']){const el=document.getElementById(id);if(el)el.style.display=role==='admin'?'inline-flex':'none';}
  }
  function clearStaffIdentity() {
    clearOpsTemplates();
    closeStaffGuestEditor();
    const app=window.KishindoApp;app.currentStaffRole=null;app.currentStaffEmail=null;app.currentStaffName=null;
    State.staffDetailLoad=(State.staffDetailLoad||0)+1;State.staffDashboardLoad=(State.staffDashboardLoad||0)+1;
    State.selectedBookingNBID=null;State.staffBookings=[];State.staffCompletion=new Map();State.staffResponseCache=new Map();
    for(const id of ['staffUserRolePill','headerLogoutBtn','importNightsBridgeBtn','manageTeamBtn','clearAllBookingsBtn']){const el=document.getElementById(id);if(el)el.style.display='none';}
    const password=document.getElementById('staffPassword');if(password)password.value='';
    for(const id of ['staffBookingsList','opsSummaryOutput','emailPreviewOutput','roomingDetailsContainer','bookingOutstandingPanel']){const el=document.getElementById(id);if(el)el.textContent='';}
    document.querySelectorAll('.modal-overlay.active').forEach(el=>el.classList.remove('active'));
    staffHistory(null,'replace');showScreen('staffAuthScreen');
  }
  async function activateStaff(email,role,name,restoreView=false) {
    applyStaffIdentity(email,role,name);
    const nbid=restoreView?window.history?.state?.kishindoStaffView?.nbid:null;
    showScreen('staffDashboardScreen');
    if(nbid)await openBookingDetail(nbid,'none');else await closeBookingDetail('replace');
  }
  async function restoreStaffSession() {
    if(!DataStore.auth)return false;
    const restoreId=State.staffAuthRestore=(State.staffAuthRestore||0)+1;
    const errEl=document.getElementById('staffAuthError');
    try{
      if(errEl)errEl.textContent='Checking your saved staff session…';
      const {data:{session},error}=await DataStore.auth.getSession();
      if(error)throw error;
      if(!session){if(errEl)errEl.textContent='';return false;}
      const verified=await DataStore.auth.getUser();
      if(verified.error)throw verified.error;
      const user=verified.data?.user;
      if(!user?.email)throw Error('Sign in again to verify your staff account.');
      const email=user.email.toLowerCase(),record=await DataStore.getStaffUser(email);
      if(State.staffAuthRestore!==restoreId)return false;
      if(!['admin','anchor'].includes(record?.role)){await DataStore.auth.signOut({scope:'local'});clearStaffIdentity();if(errEl)errEl.textContent='This account has not been granted staff access.';return false;}
      if(errEl)errEl.textContent='';await activateStaff(email,record.role,record.name||email,true);return true;
    }catch(error){
      if(State.staffAuthRestore!==restoreId)return false;
      console.error('[Kishindo] Staff session check failed:',error?.message||'Auth error');
      if(errEl){errEl.textContent='Could not verify the saved staff session. Check your connection and retry; you have not been logged out.';const retry=document.createElement('button');retry.type='button';retry.className='btn btn-outline btn-sm';retry.textContent='Retry saved session';retry.addEventListener('click',restoreStaffSession);errEl.appendChild(retry);}
      return false;
    }
  }

  // ── 10. DOM Wireup ──
  document.addEventListener('DOMContentLoaded', () => {
    if (document.getElementById('staffAuthScreen') && !DataStore.isLocalDevelopment() && !DataStore.isSupabaseConfigured()) {
      window.location.replace('index.html');
      return;
    }

    try {
      DataStore.init();
    } catch (error) {
      DataStore.initializationError = error;
    }
    const recoveryParams = new URLSearchParams(window.location.hash.slice(1));
    const isRecovery=recoveryParams.get('type')==='recovery' && Boolean(document.getElementById('staffPasswordRecoveryScreen'));

    // Setup PIN box auto-tabbing
    document.querySelectorAll('.pin-inputs').forEach(group => {
      const boxes = group.querySelectorAll('.pin-box');
      boxes.forEach((b, idx) => {
        b.addEventListener('input', () => {
          if (b.value && idx < boxes.length - 1) boxes[idx + 1].focus();
        });
        b.addEventListener('keydown', (e) => {
          if (e.key === 'Backspace' && !b.value && idx > 0) boxes[idx - 1].focus();
        });
      });
    });

    // Only the guest form autosaves; staff forms are never submitted by typing.
    const guestForm=document.getElementById('guestFormScreen');
    const onGuestEdit=event=>{
      if(event.target.matches?.('input, textarea, select')&&event.target.closest('.step-container.active')){
        if(event.target.type==='checkbox'){
          syncInterestChoices(event.target);
          if(event.target.closest('[data-field="TransportMethod"]'))syncSelfDriveField();
        }
        scheduleGuestAutosave();
      }
    };
    guestForm?.addEventListener('input',onGuestEdit);
    guestForm?.addEventListener('change',onGuestEdit);
    // Try to flush a queued draft if the guest switches tabs before the debounce.
    document.addEventListener('visibilitychange',()=>{
      if(document.visibilityState==='hidden'&&State.guestAutosaveTimer!=null){
        clearGuestAutosaveTimer();
        void runGuestAutosave();
      }
    });

    // Option cards selection
    document.addEventListener('click', (e) => {
      const card = e.target.closest('.option-card');
      if (!card) return;
      const grid = card.closest('.options-grid');
      if (!grid) return;

      const isRadio = grid.dataset.type === 'radio';
      if (isRadio) {
        const guestMatch=/^HasGuest([2-4])$/.exec(grid.dataset.field||'');
        if(guestMatch && State.activeSession && Number(guestMatch[1])<=getSuiteGuestCount(State.activeSession.booking,State.activeSession.suite) &&
          card.querySelector('input[type="radio"]')?.value==='No'){
          e.preventDefault();
          const yes=grid.querySelector('input[value="Yes"]');
          if(yes)yes.checked=true;
          State.formData[grid.dataset.field]='Yes';
          return;
        }
        grid.querySelectorAll('.option-card').forEach(c => c.classList.remove('selected'));
        card.classList.add('selected');
        const r = card.querySelector('input[type="radio"]');
        if (r) {
          r.checked = true;
          if (grid.dataset.field) {
            State.formData[grid.dataset.field] = r.value;
          }
        }
      } else {
        const cb = card.querySelector('input[type="checkbox"]');
        if (e.target !== cb) cb.checked = !cb.checked;
        card.classList.toggle('selected', cb.checked);
        syncInterestChoices(cb);
        if(grid.dataset.field==='TransportMethod')syncSelfDriveField();
      }
      if(card.closest('#guestFormScreen .step-container.active'))scheduleGuestAutosave();
    });

    // Check if running on staff.html portal
    if (document.getElementById('staffAuthScreen')) {
      if(isRecovery)showScreen('staffPasswordRecoveryScreen');
      else {showScreen('staffAuthScreen');void restoreStaffSession();}
      // Cross-tab sign-out clears displayed personal information; token refresh
      // is handled by Supabase without changing or re-rendering the current view.
      DataStore.auth?.onAuthStateChange((event)=>{
        if(event==='PASSWORD_RECOVERY'){State.staffAuthRestore=(State.staffAuthRestore||0)+1;showScreen('staffPasswordRecoveryScreen');}
        if(event==='SIGNED_OUT'){State.staffAuthRestore=(State.staffAuthRestore||0)+1;clearStaffIdentity();}
      });
      window.addEventListener('popstate',()=>{
        if(!window.KishindoApp.currentStaffRole)return;
        const nbid=window.history.state?.kishindoStaffView?.nbid;
        if(nbid)void openBookingDetail(nbid,'none');else void closeBookingDetail('none');
      });
      window.addEventListener('pageshow',event=>{
        if(!event.persisted||!window.KishindoApp.currentStaffRole)return;
        const nbid=State.selectedBookingNBID;
        if(nbid)void openBookingDetail(nbid,'none');else void closeBookingDetail('none');
      });
      if (window.KishindoApp.toggleNewBookingAgentFields) window.KishindoApp.toggleNewBookingAgentFields();
      if (window.KishindoApp.toggleEditBookingAgentFields) window.KishindoApp.toggleEditBookingAgentFields();
    }
  });

  // Export to global scope

  // ── Multi-Sheet Excel Workbook Export (SheetJS) ──
  async function downloadMultiSheetExcel() { return runFullExport('xlsx'); }

  // ── Lodge Anchor: Edit Booking Logic ──
  function syncStaffOccupancy(prefix) {
    let total=0;
    for(let i=1;i<=4;i++){
      const el=id=>document.getElementById(`${prefix}_${id}_${i}`);
      const name=el('suite')?.value;
      if(!el('occupancy'))continue;
      el('occupancy').hidden=!name;
      if(!name){if(el('extra_bed'))el('extra_bed').hidden=true;continue;}
      const capacity=suiteCapacity(name),pax=el('pax');
      pax.max=capacity;el('adults').max=capacity;el('children').max=capacity;
      const n=Number(pax.value)||0;total+=n;
      const extra=capacity>=4 ? Math.max(0,Math.min(n,capacity)-2) : 0;
      const extraBed=el('extra_bed'), extraLabel=el('extra_bed_label'), warning=el('capacity_warning');
      if(extraBed)extraBed.hidden=extra===0;
      if(extraLabel)extraLabel.textContent=extra===1?'Additional bed (guest 3)':'Additional beds (guests 3–4)';
      if(el('daybeds'))el('daybeds').value=extra===1?'1 day bed (fixed)':extra===2?'2 day beds (fixed)':'';
      if(warning)warning.hidden=n<=capacity;
    }
    const totalEl=document.getElementById(prefix+'_guests');if(totalEl)totalEl.value=total;
  }
  function setupStaffOccupancy(prefix,booking=null) {
    for(let i=1;i<=4;i++){
      const el=id=>document.getElementById(`${prefix}_${id}_${i}`);
      if(!el('pax'))continue;
      const suite=booking?.suites?.[i-1];
      const response=suite?State.staffResponseCache?.get(exportPairKey(booking.nbid,suite.name))||{}:{};
      const info=suite?suiteOccupancy(booking,suite,response):null;
      el('pax').value=info?info.count:1;
      el('adults').value=info&&!info.unknown?info.adults:'';
      el('children').value=info&&!info.unknown?info.children:'';
      for(const key of ['suite','pax','adults','children'])el(key).onchange=()=>{
        if(key==='suite'){el('pax').value=1;el('adults').value='';el('children').value='';}
        if((key==='adults'||key==='children')&&el('adults').value!==''&&el('children').value!=='')el('pax').value=Number(el('adults').value)+Number(el('children').value);
        syncStaffOccupancy(prefix);
      };
    }
    syncStaffOccupancy(prefix);
  }
  function readStaffOccupancy(prefix,i,name,oldSuite=null) {
    const value=id=>document.getElementById(`${prefix}_${id}_${i}`).value;
    const count=Number(value('pax')),a=value('adults'),c=value('children');
    if(!Number.isInteger(count)||count<1||count>suiteCapacity(name))throw new Error(name+' allows 1–'+suiteCapacity(name)+' guests.');
    const result={guestCount:count,extraBedCount:Math.max(0,count-2)};
    if(oldSuite&&Number(oldSuite.guestCount)>count)throw new Error(name+': reducing an existing allocation may hide guest information. Contact Reservations to review the allocation safely.');
    if(a!==''||c!==''){
      const adults=Number(a),children=Number(c);
      if(a===''||c===''||!Number.isInteger(adults)||!Number.isInteger(children)||adults<0||children<0||adults+children!==count)throw new Error(name+': adults + children must equal the suite guest count.');
      result.adultCount=adults;result.childCount=children;
    }else if(!oldSuite)throw new Error(name+': enter the adult and child counts (zero is allowed).');
    // Do not remove any existing classifications when an older booking is edited.
    return result;
  }
  function openEditBookingModal() {
    const booking = State.staffBookings.find(b => String(b.nbid) === String(State.selectedBookingNBID));
    if (!booking) return;

    const origNbidEl = document.getElementById("eb_original_nbid");
    if (origNbidEl) origNbidEl.value = booking.nbid;
    document.getElementById("eb_nbid").value = booking.nbid;
    const custEl = document.getElementById("eb_customer_no");
    if (custEl) custEl.value = booking.customerNumber || "";
    const aNameEl = document.getElementById("eb_agent_name");
    if (aNameEl) aNameEl.value = booking.agentName || "";
    const aEmailEl = document.getElementById("eb_agent_email");
    if (aEmailEl) aEmailEl.value = booking.agentEmail || "";

    document.getElementById("eb_contact").value = booking.contactName || "";
    document.getElementById("eb_email").value = booking.contactEmail || "";
    document.getElementById("eb_checkin").value = booking.checkIn || "";
    document.getElementById("eb_checkout").value = booking.checkOut || "";
    document.getElementById("eb_type").value = booking.bookingType || "Agent";
    configureBookingStageControl("eb_stage",booking.stage);
    document.getElementById("eb_guests").value = booking.guestCount || 2;
    const extrasEl = document.getElementById("eb_extras");
    if (extrasEl) extrasEl.value = booking.extras || "";
    const bookedEl=document.getElementById('eb_booking_date');
    if(bookedEl){bookedEl.value=knownBookingDate(booking);bookedEl.max=kishindoToday();}
    const refreshDeadlines=()=>{
      const deadlines=paymentDates({bookingDate:bookedEl?.value,checkIn:document.getElementById('eb_checkin').value});
      const depEl=document.getElementById('eb_deposit_due'),balEl=document.getElementById('eb_balance_due');
      if(depEl)depEl.value=deadlines.depositDue;
      if(balEl)balEl.value=deadlines.balanceDue;
      const note=document.getElementById('eb_payment_note');
      if(note)note.textContent=(!bookedEl?.value?'Original booking date unavailable: current date used in the payment preview. ':'')+(deadlines.fullPaymentOnly?'Full payment only: the balance deadline is due, overdue, or on or before the normal deposit deadline.':'Deposit 14 days after booking; balance 45 days before arrival.');
    };
    if(bookedEl)bookedEl.onchange=refreshDeadlines;
    document.getElementById('eb_checkin').onchange=refreshDeadlines;
    refreshDeadlines();
    const notesEl = document.getElementById("eb_notes");
    if (notesEl) notesEl.value = booking.notes || "";

    window.KishindoApp.toggleEditBookingAgentFields();

    const suites = booking.suites || [];
    [1, 2, 3, 4].forEach(idx => {
      const s = suites[idx - 1];
      const suiteSelect = document.getElementById(`eb_suite_${idx}`);
      const bedSelect = document.getElementById(`eb_bed_${idx}`);
      const pinInput = document.getElementById(`eb_pin_${idx}`);
      if (!suiteSelect) return;
      if (s) {
        suiteSelect.value = s.name;
        if (bedSelect) bedSelect.value = s.bedConfig || "King Bed";
        if (pinInput) pinInput.value = s.pin || "";
      } else {
        suiteSelect.value = "";
        if (bedSelect) bedSelect.value = "— None —";
        if (pinInput) pinInput.value = "";
      }
    });

    setupStaffOccupancy("eb",booking);
    const cancelBtn = document.getElementById("eb_cancel_toggle_btn");
    if(cancelBtn)cancelBtn.style.display=isStaffAdmin()?"inline-block":"none";
    if (booking.stage === "Cancelled") {
      cancelBtn.textContent = "🔄 Reactivate Booking";
      cancelBtn.className = "btn btn-outline btn-sm";
      cancelBtn.style.color = "var(--brand-ochre)";
    } else {
      cancelBtn.textContent = "🚫 Mark as Cancelled";
      cancelBtn.className = "btn btn-outline btn-sm";
      cancelBtn.style.color = "var(--error-rust)";
    }

    renderEditGuestLinks(booking);
    document.getElementById("editBookingModal").classList.add("active");
  }

  function closeEditBookingModal() {
    document.getElementById("editBookingModal").classList.remove("active");
  }

  async function submitEditBooking() {
    const origNbidEl = document.getElementById("eb_original_nbid");
    const newNbid = document.getElementById("eb_nbid").value.trim();
    const originalNbid = origNbidEl && origNbidEl.value ? origNbidEl.value : newNbid;
    if (!newNbid) {
      alert("NBID Number is required.");
      return;
    }

    const booking = State.staffBookings.find(b => String(b.nbid) === String(originalNbid));
    if (!booking) return;

    const enteredBookingDate=strictImportDate(document.getElementById('eb_booking_date')?.value);
    if(enteredBookingDate>kishindoToday()){alert('Booking date cannot be in the future.');return;}
    const originalBookingDate=knownBookingDate(booking), originalCheckIn=booking.checkIn;
    const proposedStage=normalizeBookingStage(document.getElementById("eb_stage").value);
    if(!isStaffAdmin()&&(proposedStage==='Cancelled')!==(normalizeBookingStage(booking.stage)==='Cancelled')){
      alert('Cancelling or restoring reservations is restricted to Administrators only.');return;
    }
    const isNbidChanged = String(newNbid) !== String(originalNbid);
    if (isNbidChanged) {
      const collision = State.staffBookings.find(b => String(b.nbid) === String(newNbid));
      if (collision) {
        alert(`Another reservation with NBID ${newNbid} (${collision.contactName}) already exists. Please use a unique NBID.`);
        return;
      }
    }

    let newSuites;
    try {
      const inventory = await DataStore.getBookings();
      if (isNbidChanged && inventory.some(b => String(b.nbid) === String(newNbid))) throw new Error('That NBID already exists.');
      const candidates = [];
      for (let idx = 1; idx <= 4; idx++) {
        const sName = document.getElementById(`eb_suite_${idx}`)?.value;
        if (!sName) continue;
        const oldSuite = (booking.suites || []).find(s => s.name === sName);
        const entered = document.getElementById(`eb_pin_${idx}`)?.value?.trim() || '';
        // Keep a valid existing PIN unless the user clears it or changes the NBID prefix.
        const pin = entered && entered === oldSuite?.pin && !isValidSuitePin(entered, newNbid) ? '' : entered;
        const sBed = document.getElementById(`eb_bed_${idx}`)?.value || 'King Bed';
        candidates.push({...oldSuite,name:sName,pin,...readStaffOccupancy('eb',idx,sName,oldSuite),bedConfig:sBed==='— None —'?'King Bed':sBed,status:oldSuite?.status||'Pending'});
      }
      if (!candidates.length) throw new Error('Please allocate at least one suite.');
      if((booking.suites||[]).some(old=>!candidates.some(s=>s.name===old.name)))throw new Error('Removing an allocated suite could affect existing guest information. Contact Reservations to arrange the change safely.');
      newSuites = allocateSuitePins(newNbid, candidates, suitePinInventory(inventory, originalNbid));
    } catch (error) {
      alert(error.message || 'Unable to allocate unique suite PINs. Please retry.');
      return;
    }

    booking.nbid = newNbid;
    booking.bookingType = document.getElementById("eb_type").value;
    const custEl = document.getElementById("eb_customer_no");
    if (custEl) booking.customerNumber = custEl.value.trim();
    const aNameEl = document.getElementById("eb_agent_name");
    booking.agentName = aNameEl ? aNameEl.value.trim() : (booking.agentName || "");
    const aEmailEl = document.getElementById("eb_agent_email");
    booking.agentEmail = aEmailEl ? aEmailEl.value.trim() : (booking.agentEmail || "");

    booking.contactName = document.getElementById("eb_contact").value.trim();
    booking.contactEmail = document.getElementById("eb_email").value.trim();
    booking.checkIn = document.getElementById("eb_checkin").value;
    booking.checkOut = document.getElementById("eb_checkout").value;
    booking.stage = proposedStage;
    booking.guestCount = newSuites.reduce((n,s)=>n+s.guestCount,0);
    if(newSuites.every(s=>Number.isInteger(s.adultCount)&&Number.isInteger(s.childCount))){booking.adultCount=newSuites.reduce((n,s)=>n+s.adultCount,0);booking.childCount=newSuites.reduce((n,s)=>n+s.childCount,0);}
    const extrasEl = document.getElementById("eb_extras");
    if (extrasEl) booking.extras = extrasEl.value.trim();
    if(enteredBookingDate&&enteredBookingDate!==originalBookingDate)booking.bookingDate=enteredBookingDate;
    if((enteredBookingDate&&enteredBookingDate!==originalBookingDate)||booking.checkIn!==originalCheckIn){
      const deadlines=paymentDates(booking);
      booking.depositDue=deadlines.depositDue;
      booking.balanceDue=deadlines.balanceDue;
    }
    const notesEl = document.getElementById("eb_notes");
    if (notesEl) booking.notes = notesEl.value.trim();

    const ciDate = new Date(booking.checkIn);
    const coDate = new Date(booking.checkOut);
    booking.nights = Math.max(1, Math.round((coDate - ciDate) / (1000 * 60 * 60 * 24)));

    const now = new Date().toISOString();
    const actorEmail = window.KishindoApp.currentStaffEmail || "system";

    booking.suites = newSuites;
    booking.updatedAt = now;
    booking.updatedBy = actorEmail;
    booking.auditLog = Array.isArray(booking.auditLog) ? booking.auditLog : [];
    booking.auditLog.push({
      action: isNbidChanged ? `Edited Reservation (NBID ${originalNbid} → ${newNbid})` : "Edited Reservation",
      by: actorEmail,
      at: now
    });

    try {
      if (isNbidChanged) {
        await DataStore.renameBookingNbid(originalNbid, booking);
        State.selectedBookingNBID = newNbid;
      } else {
        await DataStore.saveBooking(booking);
      }
    } catch (error) {
      alert(`Booking could not be saved: ${error?.message || 'Database error.'}`);
      await loadStaffDashboard();
      return;
    }

    await loadStaffDashboard();
    openBookingDetail(booking.nbid);
    closeEditBookingModal();
    alert(`Reservation NBID ${booking.nbid} successfully updated.`);
  }

  async function deleteBookingAction() {
    const nbid = State.selectedBookingNBID;
    if (!nbid) return;
    const booking = State.staffBookings.find(b => String(b.nbid) === String(nbid));
    if (!booking) return;

    const confirmMsg = `⚠️ PERMANENTLY DELETE Booking NBID ${nbid} — ${booking.contactName}?\n\nThis will remove the booking and all guest responses from Supabase and localStorage. This cannot be undone.`;
    if (!confirm(confirmMsg)) return;

    await DataStore.deleteBooking(nbid);
    await closeBookingDetail();
    alert(`Booking ${nbid} has been permanently deleted.`);
  }

  async function toggleCancelBooking() {
    if(!isStaffAdmin()){alert('Cancelling or restoring reservations is restricted to Administrators only.');return;}
    const origEl = document.getElementById("eb_original_nbid");
    const nbid = (origEl && origEl.value) ? origEl.value : document.getElementById("eb_nbid").value;
    const booking = State.staffBookings.find(b => String(b.nbid) === String(nbid));
    if (!booking) return;

    const now = new Date().toISOString();
    const actorEmail = window.KishindoApp.currentStaffEmail || "system";
    booking.auditLog = Array.isArray(booking.auditLog) ? booking.auditLog : [];

    if (booking.stage === "Cancelled") {
      booking.stage = "Provisional";
      booking.restoredBy = actorEmail;
      booking.auditLog.push({ action: "Restored Booking", by: actorEmail, at: now });
    } else {
      if (!confirm("Mark this reservation as Cancelled? All details and room numbers will be retained.")) return;
      booking.stage = "Cancelled";
      booking.cancelledBy = actorEmail;
      booking.cancelledAt = now;
      booking.auditLog.push({ action: "Cancelled Booking", by: actorEmail, at: now });
    }

    booking.updatedAt = now;
    booking.updatedBy = actorEmail;
    try { await DataStore.saveBooking(booking); }
    catch(error){alert(error?.message||'Reservation could not be updated.');await loadStaffDashboard();await openBookingDetail(booking.nbid);return;}
    await loadStaffDashboard();
    openBookingDetail(booking.nbid);
    closeEditBookingModal();
  }

  async function toggleCancelCurrentBooking() {
    if(!isStaffAdmin()){alert('Cancelling or restoring reservations is restricted to Administrators only.');return;}
    const booking = State.staffBookings.find(b => String(b.nbid) === String(State.selectedBookingNBID));
    if (!booking) return;

    const now = new Date().toISOString();
    const actorEmail = window.KishindoApp.currentStaffEmail || "system";
    booking.auditLog = Array.isArray(booking.auditLog) ? booking.auditLog : [];

    if (booking.stage === "Cancelled") {
      booking.stage = "Provisional";
      booking.restoredBy = actorEmail;
      booking.auditLog.push({ action: "Restored Booking", by: actorEmail, at: now });
    } else {
      if (!confirm("Mark this reservation as Cancelled? All guest intake records and room allocations will be safely retained.")) return;
      booking.stage = "Cancelled";
      booking.cancelledBy = actorEmail;
      booking.cancelledAt = now;
      booking.auditLog.push({ action: "Cancelled Booking", by: actorEmail, at: now });
    }

    booking.updatedAt = now;
    booking.updatedBy = actorEmail;
    try { await DataStore.saveBooking(booking); }
    catch(error){alert(error?.message||'Reservation could not be updated.');await loadStaffDashboard();await openBookingDetail(booking.nbid);return;}
    await loadStaffDashboard();
    openBookingDetail(booking.nbid);
  }

  // ── Lodge Anchor: NightsBridge Import (.xlsx, .xls, .csv) ──
  function parseDelimitedTextToMatrix(rawText) {
    const text = String(rawText || "").replace(/^\uFEFF/, "").trim();
    if (!text) return [];
    const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0);
    if (!lines.length) return [];

    // Auto-detect delimiter across first few non-empty lines (, vs ; vs tab)
    const sampleLines = lines.slice(0, Math.min(10, lines.length));
    const countUnquoted = (line, delim) => {
      let count = 0, inQ = false;
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '"') inQ = !inQ;
        else if (!inQ && line[i] === delim) count++;
      }
      return count;
    };
    const tabScore = sampleLines.reduce((s, l) => s + countUnquoted(l, "\t"), 0);
    const semiScore = sampleLines.reduce((s, l) => s + countUnquoted(l, ";"), 0);
    const commaScore = sampleLines.reduce((s, l) => s + countUnquoted(l, ","), 0);

    let delimiter = ",";
    if (tabScore >= Math.max(semiScore, commaScore) && tabScore > 0) delimiter = "\t";
    else if (semiScore > commaScore) delimiter = ";";

    const parseLine = (line) => {
      const result = [];
      let cur = "", inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (c === '"') {
          if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
          else inQuotes = !inQuotes;
        } else if (c === delimiter && !inQuotes) {
          result.push(cur.trim().replace(/^"|"$/g, ""));
          cur = "";
        } else {
          cur += c;
        }
      }
      result.push(cur.trim().replace(/^"|"$/g, ""));
      return result;
    };

    return lines.map(parseLine);
  }


  // Shared, editable mappings for both NightsBridge spreadsheets.
  function importColumnFinder(headers) {
    return (terms, exclude = null) => {
      const valid = h => h && (!exclude || !exclude.test(h));
      for (const term of terms) {
        const idx = headers.findIndex(h => valid(h) && h === term);
        if (idx !== -1) return idx;
      }
      for (const term of terms.filter(t => t.length >= 4)) {
        const idx = headers.findIndex(h => valid(h) && h.includes(term));
        if (idx !== -1) return idx;
      }
      return -1;
    };
  }

  function detectGuestImportFields(headers, findCol) {
    const flightColumns={};
    for(const [direction,aliases] of [['inbound',['inbound','arrival','arriving','flightin','inflight']],['outbound',['outbound','departure','departing','flightout','outflight']]]){
      const candidates=(terms)=>[...aliases.flatMap(alias=>terms.map(term=>alias+term)),...aliases.flatMap(alias=>terms.map(term=>term+alias))];
      flightColumns[direction+'UsedIdx']=findCol(candidates(['flightused','flightapplies','hasflight','flightrequired','flightyesno']),/number|time|airline/i);
      flightColumns[direction+'AirlineIdx']=findCol(candidates(['airline','airlinecharteroperator','flightairline','charteroperator','carrier']),/number|time/i);
      flightColumns[direction+'NumberIdx']=findCol([...candidates(['flightnumber','flightno','flightnr','flightnum']),...(direction==='inbound'?['flightinnumber','flightinno']:['flightoutnumber','flightoutno'])],/time|airline/i);
      flightColumns[direction+'TimeIdx']=findCol([...candidates(['flighttime','flightarrivaltime','flightdeparturetime','scheduledarrivaltime','scheduleddeparturetime']),...(direction==='inbound'?['flightintime','inboundtime']:['flightouttime','outboundtime'])],/date|number|airline/i);
    }
    const flightIndices=new Set(Object.values(flightColumns).filter(i=>i>=0));
    const travelCol=(terms,exclude)=> {
      const index=findCol(terms,exclude);
      return flightIndices.has(index)?-1:index;
    };
    const noAgent = /agent|agency|operator|company|channel/i;
    const fullNameIdx = findCol(["guestfullname", "guestname", "clientname", "customername", "leadguest", "contactname", "fullname", "travellername", "paxname", "bookedby", "primaryguest"], /agent|agency|first|last|sur|given|family|title|prefix|salutation|email|number|type|status|notes|diet|medical|country|nationality/i);
    const surnameIdx = findCol(["guestsurname", "clientsurname", "customersurname", "guestlastname", "clientlastname", "surname", "lastname", "familyname"], noAgent);
    let firstNameIdx = findCol(["guestfirstname", "clientfirstname", "customerfirstname", "firstname", "forename", "givenname", "guestgivenname", "guestfirstnames"], noAgent);
    if (firstNameIdx === -1 && surnameIdx !== -1) firstNameIdx = headers.findIndex(h => /^(name|guestname|clientname|customername|guestforename)$/.test(h));
    const nameIdx = fullNameIdx !== -1 && fullNameIdx !== firstNameIdx ? fullNameIdx : (firstNameIdx === -1 && surnameIdx === -1 ? headers.findIndex(h => /^(client|customer|name)$/.test(h)) : -1);
    return {
      titleIdx: findCol(["guestprefix", "guesttitle", "clienttitle", "prefix", "title", "salutation", "honorific"], noAgent),
      firstNameIdx, surnameIdx, nameIdx,
      countryIdx: findCol(["nationality", "guestnationality", "citizenship", "passportcountry", "country", "countryofresidence", "origin"], /code$|agent|agency/i),
      bedIdx: findCol(["roombedconfiguration", "bedconfiguration", "roomconfiguration", "bedconfig", "bedsetup", "beddingconfiguration", "bedding", "bedtype", "bedpreference", "bedarrangement"], /date|rate|price|number/i),
      dietIdx: findCol(["dietaryinformation", "dietaryrequirements", "dietarypreferences", "dietary", "diet", "specialdiet", "foodpreferences"], /^has/),
      medIdx: findCol(["medicalallergyinformation", "medicalallergies", "medicalconditionsallergies", "medicalinformation", "medicalconditions", "medicalnotes", "allergies", "allergy", "medical", "healthconditions"], /^has/),
      insuranceIdx: findCol(["insuranceinformation", "insurancedetails", "travelinsurance", "insurance", "medicalinsurance"], /provider|policy|number|company/i),
      insuranceProviderIdx: findCol(["insuranceprovider", "insurancecompany", "insurer"]),
      insurancePolicyIdx: findCol(["insurancepolicynumber", "policynumber", "policyno", "insurancepolicy"]),
      ...flightColumns,
      arrivalDetailsIdx: travelCol(["arrivalinformation", "arrivaldetails", "arrivalnotes", "arrivaltransport", "arrivaltransfer", "arrivalmethod", "travelarrival", "arrivaltimedetails", "arrivalflightdetails", "flightindetails", "arrivalflight", "flightin", "inboundflight"], /date|checkin|airline|number|flightno|flightnum|flightnr|flighttime|flightused|flightapplies|flightrequired/i),
      departureDetailsIdx: travelCol(["departureinformation", "departuredetails", "departurenotes", "departuretransport", "departuretransfer", "departuremethod", "traveldeparture", "departureflightdetails", "flightoutdetails", "departureflight", "flightout", "outboundflight"], /date|checkout|lastnight|airline|number|flightno|flightnum|flightnr|flighttime|flightused|flightapplies|flightrequired/i),
      dobIdx: findCol(["dateofbirth", "birthdate", "birthday", "dob"]),
      phoneIdx: findCol(["mobile", "cellphone", "cell", "telephone", "phone", "tel", "contactnumber", "contactno", "whatsapp"]),
      interestsIdx: findCol(["specialinstructions", "otherspecificinterests", "reasonsforstayother", "specificinterests", "guestinterests"], /arrival|departure|medical|diet|insurance/i),
      notesIdx: findCol(["specialrequests", "specialoccasions", "guestnotes", "requests", "comments", "notes", "remarks"], /arrival|departure|medical|diet|insurance|instruction|interest/i)
    };
  }

  function importCell(cols, idx) {
    return Number.isInteger(idx) && idx >= 0 && cols[idx] != null ? String(cols[idx]).trim() : "";
  }

  function splitImportFullName(value) {
    let name = String(value || "").trim().replace(/\s+/g, " ");
    let prefix = "";
    const titleMatch = name.match(/^(Mr|Mrs|Ms|Miss|Mx|Dr|Prof|Professor|Rev|Sir|Dame|Lady|Lord|Master)\.?\s+/i);
    if (titleMatch) {
      prefix = titleMatch[1];
      name = name.slice(titleMatch[0].length).trim();
    }
    if (name.includes(",")) {
      const [surname, ...given] = name.split(",");
      const givenParts = splitImportFullName(given.join(",").trim());
      return { prefix: prefix || givenParts.prefix, firstName: [givenParts.firstName, givenParts.surname].filter(Boolean).join(" "), surname: surname.trim() };
    }
    const words = name.split(" ").filter(Boolean);
    if (words.length < 2) return { prefix, firstName: words[0] || "", surname: "" };
    let surnameStart = words.length - 1;
    while (surnameStart > 1 && /^(van|von|de|del|da|di|du|la|le|den|der|dos|das|ter|ten)$/i.test(words[surnameStart - 1])) surnameStart--;
    return { prefix, firstName: words.slice(0, surnameStart).join(" "), surname: words.slice(surnameStart).join(" ") };
  }

  function extractImportNameParts(cols, parsed) {
    const fromFull = splitImportFullName(importCell(cols, parsed.nameIdx));
    const prefix = importCell(cols, parsed.titleIdx) || fromFull.prefix;
    const firstName = importCell(cols, parsed.firstNameIdx) || fromFull.firstName;
    const surname = importCell(cols, parsed.surnameIdx) || fromFull.surname;
    return { prefix, firstName, surname, fullName: [prefix, firstName, surname].filter(Boolean).join(" ") };
  }

  function namePartsForResponse(response, slot) {
    const fallback = splitImportFullName(response[`Guest${slot}FullName`]);
    return {
      prefix: response[`Guest${slot}Prefix`] ?? fallback.prefix,
      firstName: response[`Guest${slot}FirstName`] ?? fallback.firstName,
      surname: response[`Guest${slot}Surname`] ?? fallback.surname
    };
  }

  function normalizeImportBed(value) {
    const raw = String(value || "").trim();
    if (/twin|2\s*(single|beds?)|two\s*single|separate\s*beds?/i.test(raw)) return "Twin Beds";
    if (/king|double|married\s*bed/i.test(raw)) return "King Bed";
    return "";
  }

  function strictImportDate(value) {
    if (value == null || String(value).trim() === "") return "";
    const raw = String(value).trim();
    const candidate = /^\d{5}(?:\.\d+)?$/.test(raw) && Number(raw) > 36526 && Number(raw) < 65000 ? Number(raw) : /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(raw) ? raw.slice(0, 10) : value;
    const date = formatImportDate(candidate, "INVALID_DATE");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "";
    const parsed = new Date(date + "T00:00:00Z");
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : "";
  }

  function strictImportBirthDate(value) {
    if (value == null || String(value).trim() === "") return "";
    const raw = String(value).trim();
    const numeric = typeof value === "number" || /^\d{5}(?:\.\d+)?$/.test(raw);
    let date = "";
    if (numeric) {
      const serial = Math.floor(Number(value));
      if (serial < 61 || serial > 65000) return "";
      date = new Date(Date.UTC(1899,11,30) + serial * 86400000).toISOString().slice(0,10);
    } else {
      // Require a four-digit year so an older guest is not accidentally made a child.
      if (!/\b\d{4}\b/.test(raw) || /^(?:\d{4})$/.test(raw)) return "";
      date = strictImportDate(value);
      if (!date) {
        const match = raw.match(/^(\d{1,2})[- ]([A-Za-z]{3,9})[- ](\d{4})$/);
        if (match) {
          const month = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(match[2].toLowerCase().slice(0,3))+1;
          if (month) date = strictImportDate(match[3]+'-'+String(month).padStart(2,'0')+'-'+match[1].padStart(2,'0'));
        }
      }
    }
    return date && date <= new Date().toISOString().slice(0,10) ? date : "";
  }

  function nextImportDay(date) {
    return new Date(new Date(date + "T00:00:00Z").getTime() + 86400000).toISOString().slice(0, 10);
  }

  function resolveImportStay(cols, parsed) {
    const checkIn = strictImportDate(cols[parsed.checkinIdx]);
    const lastNightRaw = cols[parsed.lastNightIdx];
    const lastNight = strictImportDate(lastNightRaw);
    if (lastNightRaw != null && String(lastNightRaw).trim() && !lastNight) return null;
    const checkoutHeader = String(parsed.rawHeaders[parsed.checkoutIdx] || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const checkoutDate = strictImportDate(cols[parsed.checkoutIdx]);
    const explicitCheckout = /lastnight/.test(checkoutHeader) && checkoutDate ? nextImportDay(checkoutDate) : checkoutDate;
    const checkOut = lastNight ? nextImportDay(lastNight) : explicitCheckout;
    if (!checkIn || !checkOut || checkOut <= checkIn) return null;
    return { checkIn, checkOut, lastNight: lastNight || new Date(new Date(checkOut + "T00:00:00Z").getTime() - 86400000).toISOString().slice(0, 10), nights: Math.round((new Date(checkOut) - new Date(checkIn)) / 86400000) };
  }

  function restoreImportMapping(parsed, storageKey) {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "{}")[parsed.headerSignature] || {};
      const autoNotesIdx = parsed.notesIdx;
      for (const [key, idx] of Object.entries(saved)) {
        if (key.endsWith("Idx") && Object.hasOwn(parsed, key) && Number.isInteger(idx) && idx >= -1 && idx < parsed.rawHeaders.length) parsed[key] = idx;
      }
      // Redirect an older saved mapping of Special Instructions away from celebrations.
      const oldNotesHeader = String(parsed.rawHeaders[parsed.notesIdx] || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      if (/specialinstructions|otherspecificinterests|reasonsforstayother/.test(oldNotesHeader)) {
        if (!Object.hasOwn(saved, "interestsIdx")) parsed.interestsIdx = parsed.notesIdx;
        parsed.notesIdx = autoNotesIdx === parsed.interestsIdx ? -1 : autoNotesIdx;
      }
    } catch(e) {}
    return parsed;
  }

  function escapeImportHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[ch]);
  }

  const IMPORT_DETAIL_FIELDS = [
    ["Guest Prefix / Title", "titleIdx"],
    ["Guest Name / Given Name", "firstNameIdx"],
    ["Guest Surname", "surnameIdx"],
    ["Full Name (fallback if not split)", "nameIdx"],
    ["Nationality", "countryIdx"],
    ["Room / Bed Configuration", "bedIdx"],
    ["Dietary Information", "dietIdx"],
    ["Medical / Allergy Information", "medIdx"],
    ["Insurance Information", "insuranceIdx"],
    ["Insurance Provider", "insuranceProviderIdx"],
    ["Insurance Policy Number", "insurancePolicyIdx"],
    ["Arrival Information", "arrivalDetailsIdx"],
    ["Departure Information", "departureDetailsIdx"],
    ["Inbound flight applies (Yes / No)", "inboundUsedIdx"],
    ["Inbound airline / charter operator", "inboundAirlineIdx"],
    ["Inbound flight number", "inboundNumberIdx"],
    ["Inbound flight arrival time", "inboundTimeIdx"],
    ["Outbound flight applies (Yes / No)", "outboundUsedIdx"],
    ["Outbound airline / charter operator", "outboundAirlineIdx"],
    ["Outbound flight number", "outboundNumberIdx"],
    ["Outbound flight departure time", "outboundTimeIdx"],
    ["Other specific interests", "interestsIdx"]
  ];

  function detectNightsBridgeColumns(matrix) {
    if (!Array.isArray(matrix) || matrix.length < 2) return null;

    // Scan up to first 25 rows to locate actual table header row (skips NightsBridge report title/metadata banners)
    let bestRowIdx = -1;
    let bestScore = -1;
    const maxScan = Math.min(25, matrix.length - 1);

    for (let r = 0; r < maxScan; r++) {
      const row = matrix[r] || [];
      const norm = row.map(c => String(c || "").toLowerCase().trim().replace(/[^a-z0-9]/g, ""));
      const nonEmpty = norm.filter(Boolean);
      if (nonEmpty.length < 2) continue;

      let score = 0;
      if (norm.some(h => /^(bookingnumber|bookingno|bookingid|nbbookingid|nightsbridgebookingid|nbid|bbid|reservationnumber|reservationno|resno|resnumber|bookingref|booking)$/.test(h) || (/booking(no|number|id|ref)/.test(h) && !/agent|date|status/.test(h)))) score += 3;
      if (norm.some(h => /arrival|checkin|startdate|arrivedate/.test(h) && !/amount|total|deposit/.test(h))) score += 2;
      if (norm.some(h => /departure|checkout|enddate|departdate|depdate|deptdate|lastnight|outdate|leavingdate/.test(h) && !/amount|total|deposit/.test(h))) score += 2;
      if (norm.some(h => /^(room|unit|suite|accommodation|roomname|unitname|roomtype|suitetype)$/.test(h) || /(roomname|unitname|suitetype|roomtype)/.test(h))) score += 2;
      if (norm.some(h => /(guestname|clientname|customername|leadguest|surname|lastname|firstname|bookedby)/.test(h) || /^(guest|client|customer|name)$/.test(h))) score += 2;
      if (norm.some(h => /(adults|children|pax|status|agent|customerno|clientno|customernumber|clientnumber)/.test(h))) score += 1;

      if (score > bestScore) {
        bestScore = score;
        bestRowIdx = r;
      }
    }

    if (bestRowIdx === -1 || bestScore < 4) return null;

    const rawHeaders = (matrix[bestRowIdx] || []).map(h => String(h || "").trim());
    const headers = rawHeaders.map(h => h.toLowerCase().trim().replace(/flight\s*#/g,"flightnumber").replace(/[^a-z0-9]/g, ""));

    const findCol = importColumnFinder(headers);

    // 1. Booking Number / NBID (Prefer explicit NBID / BBID / Booking Number; strictly ignores Line ID, Agent Ref, Invoice Ref, Dates)
    let nbidIdx = findCol(
      [
        "nbid", "bbid", "nightsbridgebookingid", "nbbookingid", "nightsbridgeref", "nightsbridgereference",
        "bookingnumber", "bookingno", "bookingid", "reservationnumber", "reservationno", "resno", "resnumber",
        "bookingref", "confirmationno"
      ],
      /line|item|row|internal|agent|client|customer|guest|property|invoice|voucher|channel|date|time|status|type|stage|source|amount|total|deposit|balance|fee|room|unit/i
    );
    if (nbidIdx === -1) {
      nbidIdx = headers.findIndex(h => {
        if (/line|item|row|internal|agent|client|customer|guest|property|invoice|voucher|channel|date|time|status|type|stage|source|amount|total|deposit|balance|fee|room|unit/i.test(h)) return false;
        return /^(booking|reference|ref|foliono|folio|res)$/.test(h);
      });
    }

    // 2. Customer / Client Number
    let customerNoIdx = findCol(
      [
        "customernumber", "customerno", "customerid", "customercode", "custno", "custid",
        "clientnumber", "clientno", "clientid", "clientcode", "guestid"
      ],
      /agent|agency|booking/i
    );

    // Guest detail columns include separate name fields and an optional combined name.
    const guestFields = detectGuestImportFields(headers, findCol);

    let emailIdx = findCol(
      ["guestemail", "clientemail", "customeremail", "emailaddress", "email", "mail"],
      /agent|agency|channel|company|number|id$/i
    );

    // 4. Stay dates are distinct from free-text travel information.
    const excludeDate = /deposit|total|amount|paid|cost|price|balance|rate|time|fee|levy|discount|details|information|notes|flight|transport|transfer|method|location|airport/i;
    const checkinIdx = findCol(["checkindate", "arrivaldate", "arrivedate", "startdate", "fromdate", "checkin", "arrival"], excludeDate);
    const checkoutIdx = findCol(["checkoutdate", "departuredate", "depdate", "deptdate", "departdate", "enddate", "todate", "leavingdate", "outdate", "dateout", "stayend", "checkout", "departure"], /lastnight|deposit|total|amount|paid|cost|price|balance|rate|time|fee|levy|discount|details|information|notes|flight|transport|transfer|method|location|airport/i);
    const lastNightIdx = findCol(["lastnightdate", "lastnight", "laststayednight", "finalnight"], excludeDate);
    const bookingDateIdx = findCol(["bookingdate","reservationdate","datebooked","bookedon","dateofbooking","bookingcreateddate","reservationcreateddate"], excludeDate);

    // 5. Room / Accommodation (Prefer specific Room/Unit name e.g. "Ussuri Suite (Room 2)" before generic Room Type package descriptions)
    let roomIdx = findCol(
      ["roomname", "unitname", "room", "unit", "suite", "accommodation", "suitetype", "roomtype"],
      /rate|price|amount|total|count|qty|notes|nights|configuration|config|bed|setup/i
    );

    // 6. Guest Count / Pax (Includes Adults + Children!)
    const totalPaxIdx = findCol(["totalpax", "totalguests", "totalpersons", "allpax"]);
    let adultsIdx = findCol(["adults", "adult", "paxadults"], /total|rate|price/i);
    let childrenIdx = findCol(["children", "child", "kids", "infants", "paxchildren"], /total|rate|price/i);
    const genericPaxIdx = findCol(["pax", "guests", "persons", "occupancy", "qty"], /rate|price|amount/i);

    let guestNumIdx = findCol(["guestno", "guestnr", "guestnumber", "guestnum", "guestindex", "personno", "paxno", "guestseq"], /name|client|customer|country|diet|medical/i);
    if (guestNumIdx === -1) guestNumIdx = rawHeaders.findIndex(h => /^(guest|person|pax)\s*#$/i.test(h));
    const guestTypeIdx = findCol(["guesttype", "persontype", "occupanttype", "guestcategory", "paxcategory"]);

    // 7. Status & Agency
    let statusIdx = findCol(["bookingstatus", "status", "state"]);
    let agentIdx = findCol(["agentname", "agencyname", "agency", "agent", "source", "channel", "touroperator", "dmc", "company"], /email|mail|ref|no$|number|id$/i);
    let agentEmailIdx = findCol(["agentemail", "agencyemail", "channelmail", "companyemail", "agentmail"]);
    const agentRefIdx = findCol(["agentref", "agentreference", "channelref", "agencyref"]);

    const headerSignature = headers.join("|");
    const dataRows = matrix.slice(bestRowIdx + 1).filter(r => Array.isArray(r) && r.some(c => String(c ?? "").trim() !== ""));
    return restoreImportMapping({
      headerRowIdx: bestRowIdx, headerSignature, rawHeaders, dataRows,
      nbidIdx, customerNoIdx, emailIdx, bookingDateIdx, checkinIdx, checkoutIdx, lastNightIdx,
      roomIdx, guestNumIdx, guestTypeIdx, totalPaxIdx, adultsIdx, childrenIdx, genericPaxIdx,
      statusIdx, agentIdx, agentEmailIdx, agentRefIdx, ...guestFields
    }, "kishindo_nb_col_map_v2");
  }

  function formatImportDate(val, fallbackDate) {
    if (val == null || val === "") return fallbackDate || new Date().toISOString().split("T")[0];

    // Excel serial number (e.g. 46370 from XLSX raw cell)
    if (typeof val === "number" && val > 36526 && val < 65000) {
      if (typeof XLSX !== "undefined" && XLSX.SSF && XLSX.SSF.parse_date_code) {
        const dc = XLSX.SSF.parse_date_code(val);
        if (dc && dc.y && dc.m && dc.d) {
          return `${dc.y}-${String(dc.m).padStart(2, "0")}-${String(dc.d).padStart(2, "0")}`;
        }
      }
      const utc = new Date(Date.UTC(1899, 11, 30) + Math.floor(val) * 86400000);
      return utc.toISOString().split("T")[0];
    }

    if (val instanceof Date && !isNaN(val.getTime())) {
      const adj = new Date(val.getTime() + 12 * 3600000);
      return adj.toISOString().split("T")[0];
    }

    const cleaned = String(val).trim();
    // Reject payment amounts, currencies, decimals
    if (/^[R$€£]|(\.\d{2}$)/.test(cleaned.replace(/\s/g, "")) || (/^\d{5,}$/.test(cleaned) && !(Number(cleaned) > 36526 && Number(cleaned) < 65000))) {
      return fallbackDate || new Date().toISOString().split("T")[0];
    }

    if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) return cleaned;

    const parts = cleaned.split(/[-/.]/);
    if (parts.length === 3) {
      if (parts[0].length === 4) {
        return `${parts[0]}-${parts[1].padStart(2, "0")}-${parts[2].padStart(2, "0")}`;
      }
      if (parts[2].length === 2) parts[2] = "20" + parts[2];
      return `${parts[2]}-${parts[1].padStart(2, "0")}-${parts[0].padStart(2, "0")}`;
    }

    const d = new Date(cleaned);
    if (!isNaN(d.getTime()) && d.getFullYear() >= 2020 && d.getFullYear() <= 2040) {
      const pad = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }

    return fallbackDate || new Date().toISOString().split("T")[0];
  }

  function renderNightsBridgeMappingPreview(parsed) {
    State.pendingParsedColumns = parsed || null;
    const previewEl = document.getElementById("nb_import_preview");
    if (!previewEl) return;
    if (!parsed) {
      previewEl.style.display = "block";
      previewEl.style.borderLeftColor = "var(--error-rust)";
      previewEl.innerHTML = `<strong style="color:var(--error-rust);">⚠️ Could not automatically detect a NightsBridge header row.</strong><br>Ensure your spreadsheet or pasted text includes column headers such as <code>Booking Number</code>, <code>Guest Name</code> (or <code>Surname</code>), <code>Arrival</code>, <code>Departure</code>, and <code>Room</code>.`;
      return;
    }

    const sampleRow = parsed.dataRows[0] || [];
    const formatSample = (idx, isDate = false) => {
      if (idx === -1 || sampleRow[idx] == null || sampleRow[idx] === "") return "—";
      const raw = sampleRow[idx];
      if (isDate) return strictImportDate(raw) || String(raw).trim().slice(0, 28);
      return String(raw).trim().slice(0, 28);
    };

    const makeSelect = (fieldKey, currentIdx, isDate = false) => {
      const options = [`<option value="-1"${currentIdx === -1 ? " selected" : ""}>— Not Mapped —</option>`];
      parsed.rawHeaders.forEach((hdr, i) => {
        const label = hdr || `Column ${i + 1}`;
        const sample = formatSample(i, isDate);
        options.push(`<option value="${i}"${currentIdx === i ? " selected" : ""}>Col ${i + 1}: ${escapeImportHtml(label)} (${escapeImportHtml(sample)})</option>`);
      });
      return `<select onchange="window.KishindoApp.updateImportColMapping('${fieldKey}', this.value)" style="font-size:11px; padding:3px 6px; border:1px solid var(--border-light); border-radius:3px; background:#fff; max-width:250px;">${options.join("")}</select>`;
    };

    previewEl.style.display = "block";
    previewEl.style.borderLeftColor = (parsed.nbidIdx !== -1 && parsed.checkinIdx !== -1 && (parsed.lastNightIdx !== -1 || parsed.checkoutIdx !== -1)) ? "var(--olive-sage)" : "var(--brand-ochre)";
    previewEl.innerHTML = `
      <div style="font-weight:700; text-transform:uppercase; letter-spacing:0.1em; font-size:10px; color:var(--charcoal-dark); margin-bottom:8px;">
        Column Mapping Preview · Header Row ${parsed.headerRowIdx + 1} · ${parsed.dataRows.length} Row(s) Ready
      </div>
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(230px, 1fr)); gap:6px 12px; font-size:11px;">
        <div><strong>NBID (Booking ID):</strong><br>${makeSelect("nbidIdx", parsed.nbidIdx)}</div>
        ${IMPORT_DETAIL_FIELDS.map(([label, key]) => `<div><strong>${label}:</strong><br>${makeSelect(key, parsed[key])}</div>`).join("")}
        <div><strong>Customer / Client No:</strong><br>${makeSelect("customerNoIdx", parsed.customerNoIdx)}</div>
        <div><strong>Booking Date:</strong><br>${makeSelect("bookingDateIdx", parsed.bookingDateIdx, true)}</div>
        <div><strong>Check-In Date:</strong><br>${makeSelect("checkinIdx", parsed.checkinIdx, true)}</div>
        <div><strong>Last Night:</strong><br>${makeSelect("lastNightIdx", parsed.lastNightIdx, true)}<small style="display:block;">Check-out = Last Night + 1 day</small></div>
        <div><strong>Check-Out Date:</strong><br>${makeSelect("checkoutIdx", parsed.checkoutIdx, true)}<small style="display:block;">Used when Last Night is blank</small></div>
        <div><strong>Room / Suite:</strong><br>${makeSelect("roomIdx", parsed.roomIdx)}</div>
        <div><strong>Guest # (per suite, 1–4):</strong><br>${makeSelect("guestNumIdx", parsed.guestNumIdx)}</div>
        <div><strong>Adults:</strong><br>${makeSelect("adultsIdx", parsed.adultsIdx)}</div>
        <div><strong>Children:</strong><br>${makeSelect("childrenIdx", parsed.childrenIdx)}</div>
        <div><strong>Booking Status:</strong><br>${makeSelect("statusIdx", parsed.statusIdx)}</div>
        <div><strong>Agent / Source:</strong><br>${makeSelect("agentIdx", parsed.agentIdx)}</div>
        <div><strong>Guest Email:</strong><br>${makeSelect("emailIdx", parsed.emailIdx)}</div>
      </div>
    `;
  }

  function updateImportColMapping(fieldKey, rawVal) {
    const parsed = State.pendingParsedColumns;
    if (!parsed) return;
    const idx = Number(rawVal);
    if (!fieldKey.endsWith("Idx") || !Object.hasOwn(parsed, fieldKey) || !Number.isInteger(idx) || idx < -1 || idx >= parsed.rawHeaders.length) return;
    parsed[fieldKey] = idx;

    // Persist preference for this exact spreadsheet header layout
    try {
      const savedAll = JSON.parse(localStorage.getItem("kishindo_nb_col_map_v2") || "{}");
      savedAll[parsed.headerSignature] = savedAll[parsed.headerSignature] || {};
      savedAll[parsed.headerSignature][fieldKey] = parsed[fieldKey];
      localStorage.setItem("kishindo_nb_col_map_v2", JSON.stringify(savedAll));
    } catch(e) {}

    renderNightsBridgeMappingPreview(parsed);
  }

  function normalizeSuiteName(roomRaw) {
    const raw = String(roomRaw || "").trim();
    if (!raw) return "";
    if (/^[1-4]$/.test(raw)) return ["", "Tibo", "Ussuri", "Zaria", "Guide"][Number(raw)];
    if (/tibo|suite\s*1\b|room\s*1\b/i.test(raw)) return "Tibo";
    if (/zaria|suite\s*3\b|room\s*3\b/i.test(raw)) return "Zaria";
    if (/guide|photograph|suite\s*4\b|room\s*4\b/i.test(raw)) return "Guide";
    if (/ussuri|suite\s*2\b|room\s*2\b/i.test(raw)) return "Ussuri";
    return "";
  }

  function extractNbidFromCell(rawNbidVal) {
    if (rawNbidVal == null || rawNbidVal === "") return "";
    const nbidStr = (typeof rawNbidVal === "number")
      ? String(Math.trunc(rawNbidVal))
      : String(rawNbidVal).trim().replace(/^#/, "");
    const digitsOnly = nbidStr.replace(/[^0-9]/g, "");
    const nbid = (digitsOnly.length >= 4 && !/[a-z]/i.test(nbidStr.replace(/^(nb|bb|res|bk)[-_\s]*/i, "")))
      ? digitsOnly
      : nbidStr.replace(/\s+/g, "");
    return nbid.length >= 2 ? nbid : "";
  }

  function openNightsBridgeModal() {
    if(!isStaffAdmin()){alert('NightsBridge imports are restricted to Administrators only.');return;}
    if (State.importInProgress) return;
    setImportStatus("");
    State.pendingImportMatrix = null;
    State.pendingParsedColumns = null;
    State.pendingGuestMatrix = null;
    State.pendingGuestParsedColumns = null;

    const fileInput = document.getElementById("nb_file_input");
    if (fileInput) fileInput.value = "";
    const masterText = document.getElementById("nb_csv_textarea");
    const guestText = document.getElementById("nb_guest_csv_textarea");
    if (masterText) masterText.value = "";
    if (guestText) guestText.value = "";
    const guestFileInput = document.getElementById("nb_guest_file_input");
    if (guestFileInput) guestFileInput.value = "";

    const statusEl = document.getElementById("nb_file_status");
    if (statusEl) statusEl.textContent = "Master reservations, NBIDs, check-in/out dates, rooms & pax";
    const guestStatusEl = document.getElementById("nb_guest_file_status");
    if (guestStatusEl) guestStatusEl.textContent = "Joins guest names, nationality, bed setup, dietary, medical, insurance, travel & contact details by NBID + Room + Guest #";

    const previewEl = document.getElementById("nb_import_preview");
    if (previewEl) previewEl.style.display = "none";
    const guestPreviewEl = document.getElementById("nb_guest_import_preview");
    if (guestPreviewEl) guestPreviewEl.style.display = "none";

    document.getElementById("nightsBridgeModal").classList.add("active");
  }

  function closeNightsBridgeModal() {
    if (State.importInProgress) return;
    document.getElementById("nightsBridgeModal").classList.remove("active");
  }

  function handleNightsBridgeTextInput() {
    State.pendingImportMatrix = null;
    const text = document.getElementById("nb_csv_textarea").value.trim();
    const previewEl = document.getElementById("nb_import_preview");
    if (!text) {
      State.pendingParsedColumns = null;
      if (previewEl) previewEl.style.display = "none";
      return;
    }
    const matrix = parseDelimitedTextToMatrix(text);
    renderNightsBridgeMappingPreview(detectNightsBridgeColumns(matrix));
  }

  function readSpreadsheetFile(file, detectFn, onLoaded) {
    const isExcel = /\.(xlsx|xls)$/i.test(file.name);
    if (isExcel) {
      if (typeof XLSX === "undefined") {
        alert("Excel reader library failed to load. Please refresh the page and try again.");
        return;
      }
      const reader = new FileReader();
      reader.onload = (e) => {
        try {
          const data = new Uint8Array(e.target.result);
          const wb = XLSX.read(data, { type: "array", cellDates: false });
          let chosenMatrix = [];
          let parsed = null;
          for (const sheetName of wb.SheetNames) {
            const ws = wb.Sheets[sheetName];
            const m = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: "" });
            const attempt = detectFn(m);
            if (attempt) {
              chosenMatrix = m;
              parsed = attempt;
              break;
            }
            if (!chosenMatrix.length && m.length > 1) chosenMatrix = m;
          }
          const previewText = chosenMatrix.slice(0, 15).map(r => r.map(c => (typeof c === "number" && c > 36526 && c < 65000) ? formatImportDate(c) : String(c ?? "")).join("\t")).join("\n");
          onLoaded({ isExcel: true, matrix: chosenMatrix, parsed: parsed || detectFn(chosenMatrix), previewText });
        } catch (err) {
          alert("Could not read this Excel file: " + err.message);
        }
      };
      reader.readAsArrayBuffer(file);
    } else {
      const reader = new FileReader();
      reader.onload = (e) => {
        const text = e.target.result;
        const matrix = parseDelimitedTextToMatrix(text);
        onLoaded({ isExcel: false, matrix: null, parsed: detectFn(matrix), previewText: text });
      };
      reader.readAsText(file);
    }
  }

  function handleNightsBridgeFileInput(event) {
    const file = event.target.files[0];
    if (!file) return;
    const statusEl = document.getElementById("nb_file_status");
    readSpreadsheetFile(file, detectNightsBridgeColumns, ({ isExcel, matrix, parsed, previewText }) => {
      State.pendingImportMatrix = matrix;
      if (statusEl) statusEl.innerHTML = `<strong style="color:var(--olive-sage);">Loaded ${isExcel ? "Excel" : "CSV"}:</strong> ${escapeImportHtml(file.name)}`;
      document.getElementById("nb_csv_textarea").value = previewText;
      renderNightsBridgeMappingPreview(parsed);
    });
  }

  // ── Linked Guest Details Spreadsheet Parser (Joined by NBID + Room + Guest #) ──
  function detectGuestSheetColumns(matrix) {
    if (!Array.isArray(matrix) || matrix.length < 2) return null;

    let bestRowIdx = -1;
    let bestScore = -1;
    const maxScan = Math.min(25, matrix.length - 1);

    for (let r = 0; r < maxScan; r++) {
      const row = matrix[r] || [];
      const norm = row.map(c => String(c || "").toLowerCase().trim().replace(/[^a-z0-9]/g, ""));
      if (norm.filter(Boolean).length < 2) continue;

      let score = 0;
      if (norm.some(h => /^(bookingnumber|bookingno|bookingid|nbbookingid|nightsbridgebookingid|nbid|bbid|bookingref|bookingnr|booking)$/.test(h) || (/booking(no|nr|number|id|ref)/.test(h) && !/agent|date|status/.test(h)))) score += 3;
      if (norm.some(h => /(guestname|clientname|customername|surname|lastname|firstname|fullname)/.test(h) || /^(guest|client|customer|name)$/.test(h))) score += 2;
      if (norm.some(h => /(country|nationality|diet|dietary|medical|allerg|dob|dateofbirth|birthdate|guesttype|persontype)/.test(h))) score += 2;
      if (norm.some(h => /(room|unit|suite|guestno|guestnumber|customerno|clientno|customernumber|clientnumber|mobile|phone|email)/.test(h))) score += 1;

      if (score > bestScore) {
        bestScore = score;
        bestRowIdx = r;
      }
    }

    if (bestRowIdx === -1 || bestScore < 3) return null;

    const rawHeaders = (matrix[bestRowIdx] || []).map(h => String(h || "").trim());
    const headers = rawHeaders.map(h => h.toLowerCase().trim().replace(/flight\s*#/g,"flightnumber").replace(/[^a-z0-9]/g, ""));

    const findCol = importColumnFinder(headers);

    let nbidIdx = findCol(
      ["nbid", "bbid", "nightsbridgebookingid", "nbbookingid", "bookingnr", "bookingnumber", "bookingno", "bookingid", "reservationno", "resno", "bookingref"],
      /line|item|row|internal|agent|client|customer|guest|property|invoice|voucher|channel|date|time|status|amount|total/i
    );
    if (nbidIdx === -1) {
      nbidIdx = headers.findIndex(h => /^(booking|ref|reference)$/.test(h));
    }

    let roomIdx = findCol(
      ["roomname", "unitname", "room", "unit", "suite", "accommodation"],
      /rate|price|amount|total|count|qty|notes|configuration|config|bed|setup/i
    );

    let guestNumIdx = findCol(
      ["guestno", "guestnr", "guestnumber", "guestnum", "guestindex", "personno", "paxno", "guestseq"],
      /name|surname|email|country|diet|med|client|customer/i
    );
    if (guestNumIdx === -1) {
      guestNumIdx = rawHeaders.findIndex(r => /^(guest\s*#|person\s*#|pax\s*#|guest\s*no\.?|guest\s*nr\.?)$/i.test(String(r || "").trim()));
    }

    let guestTypeIdx = findCol(["guesttype", "persontype", "occupanttype", "guestcategory", "paxcategory"]);

    let customerNoIdx = findCol(
      ["customernumber", "customerno", "customernr", "customerid", "customercode", "custno", "clientnumber", "clientno", "clientnr", "clientid", "clientcode", "profileid"],
      /agent|agency|booking/i
    );

    const guestFields = detectGuestImportFields(headers, findCol);
    const emailIdx = findCol(["guestemail", "clientemail", "customeremail", "emailaddress", "email", "mail"], /agent|agency|company/i);
    const headerSignature = headers.join("|");
    const dataRows = matrix.slice(bestRowIdx + 1).filter(r => Array.isArray(r) && r.some(c => String(c ?? "").trim() !== ""));
    return restoreImportMapping({
      headerRowIdx: bestRowIdx, headerSignature, rawHeaders, dataRows,
      nbidIdx, roomIdx, guestNumIdx, guestTypeIdx, customerNoIdx, emailIdx, ...guestFields
    }, "kishindo_nb_guest_col_map_v2");
  }

  function renderGuestSheetMappingPreview(parsed) {
    State.pendingGuestParsedColumns = parsed || null;
    const previewEl = document.getElementById("nb_guest_import_preview");
    if (!previewEl) return;
    if (!parsed) {
      previewEl.style.display = "block";
      previewEl.style.borderLeftColor = "var(--error-rust)";
      previewEl.innerHTML = `<strong style="color:var(--error-rust);">⚠️ Could not automatically detect Guest Spreadsheet headers.</strong><br>Include columns like <code>Booking NBID / Booking Nr</code>, <code>Room</code>, <code>Guest Name</code> (or <code>Surname</code>), <code>Country</code>, and <code>Dietary</code>.`;
      return;
    }

    const sampleRow = parsed.dataRows[0] || [];
    const formatSample = (idx, isDate = false) => {
      if (idx === -1 || sampleRow[idx] == null || sampleRow[idx] === "") return "—";
      const raw = sampleRow[idx];
      if (isDate) return strictImportDate(raw) || String(raw).trim().slice(0, 28);
      return String(raw).trim().slice(0, 26);
    };

    const makeSelect = (fieldKey, currentIdx, isDate = false) => {
      const options = [`<option value="-1"${currentIdx === -1 ? " selected" : ""}>— Not Mapped —</option>`];
      parsed.rawHeaders.forEach((hdr, i) => {
        const label = hdr || `Column ${i + 1}`;
        const sample = formatSample(i, isDate);
        options.push(`<option value="${i}"${currentIdx === i ? " selected" : ""}>Col ${i + 1}: ${escapeImportHtml(label)} (${escapeImportHtml(sample)})</option>`);
      });
      return `<select onchange="window.KishindoApp.updateGuestColMapping('${fieldKey}', this.value)" style="font-size:11px; padding:3px 6px; border:1px solid var(--border-light); border-radius:3px; background:#fff; max-width:240px;">${options.join("")}</select>`;
    };

    previewEl.style.display = "block";
    previewEl.style.borderLeftColor = parsed.nbidIdx !== -1 ? "var(--olive-sage)" : "var(--error-rust)";
    previewEl.innerHTML = `
      <div style="font-weight:700; text-transform:uppercase; letter-spacing:0.1em; font-size:10px; color:var(--charcoal-dark); margin-bottom:8px;">
        Detected Guest Sheet Columns · Header Row ${parsed.headerRowIdx + 1} · ${parsed.dataRows.length} Guest Row(s)
      </div>
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:6px 12px; font-size:11px;">
        <div><strong>Join Key · Booking NBID / Nr:</strong><br>${makeSelect("nbidIdx", parsed.nbidIdx)}</div>
        <div><strong>Join Key · Room / Suite:</strong><br>${makeSelect("roomIdx", parsed.roomIdx)}</div>
        <div><strong>Join Key · Guest # (per suite, 1–4):</strong><br>${makeSelect("guestNumIdx", parsed.guestNumIdx)}</div>
        <div><strong>Guest Type:</strong><br>${makeSelect("guestTypeIdx", parsed.guestTypeIdx)}</div>
        <div><strong>Customer / Client No:</strong><br>${makeSelect("customerNoIdx", parsed.customerNoIdx)}</div>
        ${IMPORT_DETAIL_FIELDS.map(([label, key]) => `<div><strong>${label}:</strong><br>${makeSelect(key, parsed[key])}</div>`).join("")}
        <div><strong>Date of Birth:</strong><br>${makeSelect("dobIdx", parsed.dobIdx, true)}</div>
        <div><strong>Email:</strong><br>${makeSelect("emailIdx", parsed.emailIdx)}</div>
        <div><strong>Phone / Mobile:</strong><br>${makeSelect("phoneIdx", parsed.phoneIdx)}</div>
        <div><strong>Special Notes / Requests:</strong><br>${makeSelect("notesIdx", parsed.notesIdx)}</div>
      </div>
    `;
  }

  function updateGuestColMapping(fieldKey, rawVal) {
    const parsed = State.pendingGuestParsedColumns;
    if (!parsed) return;
    const idx = Number(rawVal);
    if (!fieldKey.endsWith("Idx") || !Object.hasOwn(parsed, fieldKey) || !Number.isInteger(idx) || idx < -1 || idx >= parsed.rawHeaders.length) return;
    parsed[fieldKey] = idx;
    try {
      const savedAll = JSON.parse(localStorage.getItem("kishindo_nb_guest_col_map_v2") || "{}");
      savedAll[parsed.headerSignature] = savedAll[parsed.headerSignature] || {};
      savedAll[parsed.headerSignature][fieldKey] = parsed[fieldKey];
      localStorage.setItem("kishindo_nb_guest_col_map_v2", JSON.stringify(savedAll));
    } catch(e) {}
    renderGuestSheetMappingPreview(parsed);
  }

  function handleNightsBridgeGuestTextInput() {
    State.pendingGuestMatrix = null;
    const text = document.getElementById("nb_guest_csv_textarea").value.trim();
    const previewEl = document.getElementById("nb_guest_import_preview");
    if (!text) {
      State.pendingGuestParsedColumns = null;
      if (previewEl) previewEl.style.display = "none";
      return;
    }
    const matrix = parseDelimitedTextToMatrix(text);
    renderGuestSheetMappingPreview(detectGuestSheetColumns(matrix));
  }

  function handleNightsBridgeGuestFileInput(event) {
    const file = event.target.files[0];
    if (!file) return;
    const statusEl = document.getElementById("nb_guest_file_status");
    readSpreadsheetFile(file, detectGuestSheetColumns, ({ isExcel, matrix, parsed, previewText }) => {
      State.pendingGuestMatrix = matrix;
      if (statusEl) statusEl.innerHTML = `<strong style="color:var(--olive-sage);">Loaded ${isExcel ? "Excel" : "CSV"}:</strong> ${escapeImportHtml(file.name)}`;
      document.getElementById("nb_guest_csv_textarea").value = previewText;
      renderGuestSheetMappingPreview(parsed);
    });
  }

  function importBlank(value) {
    return value == null || (typeof value === "string" && !value.trim());
  }

  function fillImportField(record, key, value) {
    if (!importBlank(record[key]) || importBlank(value)) return false;
    record[key] = value;
    return true;
  }

  function importNameKey(value) {
    const parts = splitImportFullName(value);
    return [parts.firstName, parts.surname].join(" ").trim().toLowerCase();
  }

  // Group by the booking AND the mapped room, then rank actual distinct guests
  // in that room. A source guest #3/#4 for room two becomes Guest 1/Guest 2.
  function buildImportRoster(rows, parsed, roomForRow) {
    const rooms = new Map(), namesAcrossRooms = new Map();
    const slots = new Map(), conflicts = new Set(), counts = new Map();
    for (const cols of rows) {
      const nbid = extractNbidFromCell(cols[parsed.nbidIdx]);
      const room = roomForRow(cols, nbid);
      if (!nbid || !room) continue;
      const key = JSON.stringify([String(nbid), room]);
      const name = importNameKey(extractImportNameParts(cols, parsed).fullName);
      const customer = importCell(cols, parsed.customerNoIdx);
      const guestNumber = parseInt(importCell(cols, parsed.guestNumIdx).replace(/[^0-9]/g, ""), 10);
      const number = guestNumber > 0 ? guestNumber : null;
      const identity = name ? `name:${name}` : customer ? `client:${customer}` : number ? `number:${number}` : "";
      if (!identity) continue;
      if (!rooms.has(key)) rooms.set(key, new Map());
      const people = rooms.get(key);
      if (!people.has(identity)) people.set(identity, { number, rows: [], name, nbid, room });
      const person = people.get(identity);
      if (number && (!person.number || number < person.number)) person.number = number;
      person.rows.push(cols);
      if (name) {
        const nameKey = JSON.stringify([String(nbid), name]);
        if (!namesAcrossRooms.has(nameKey)) namesAcrossRooms.set(nameKey, new Set());
        namesAcrossRooms.get(nameKey).add(room);
      }
    }
    for (const [key, people] of rooms) {
      const sorted = [...people.values()].sort((a,b) => (a.number ?? Infinity) - (b.number ?? Infinity));
      let slot = 0;
      for (const person of sorted) {
        const repeatedAcrossRooms = person.name && namesAcrossRooms.get(JSON.stringify([String(person.nbid), person.name]))?.size > 1;
        if (repeatedAcrossRooms || slot >= suiteCapacity(person.room)) {
          for (const row of person.rows) conflicts.add(row);
          continue;
        }
        slot++;
        for (const row of person.rows) slots.set(row, slot);
      }
      counts.set(key, slot);
    }
    return { slots, conflicts, counts, key: (nbid, room) => JSON.stringify([String(nbid), room]) };
  }

  function fillMissingStay(booking, stay) {
    let changed = false;
    const savedCheckIn = strictImportDate(booking.checkIn);
    const savedCheckOut = strictImportDate(booking.checkOut);
    const savedLastNight = strictImportDate(booking.lastNight);
    const checkout = savedCheckOut || (savedLastNight ? nextImportDay(savedLastNight) : stay?.checkOut);
    const checkin = savedCheckIn || stay?.checkIn;
    if (checkin && checkout && checkin < checkout) {
      changed = fillImportField(booking, "checkIn", checkin) || changed;
      changed = fillImportField(booking, "checkOut", checkout) || changed;
      const lastNight = new Date(new Date(checkout + "T00:00:00Z").getTime() - 86400000).toISOString().slice(0, 10);
      changed = fillImportField(booking, "lastNight", lastNight) || changed;
      changed = fillImportField(booking, "nights", Math.round((new Date(checkout) - new Date(checkin)) / 86400000)) || changed;
    }
    return changed;
  }

  async function applyLinkedGuestSheet(parsedGuests, existingBookings, progress = () => {}) {
    if(!isStaffAdmin())throw new Error("NightsBridge imports are restricted to Administrators only.");
    const { dataRows, nbidIdx, roomIdx, guestTypeIdx, customerNoIdx, countryIdx, dobIdx, emailIdx,
      phoneIdx, dietIdx, medIdx, interestsIdx, notesIdx, bedIdx, insuranceIdx, insuranceProviderIdx,
      insurancePolicyIdx, arrivalDetailsIdx, departureDetailsIdx } = parsedGuests;
    const actorEmail = window.KishindoApp.currentStaffEmail || "system";
    const now = new Date().toISOString();
    let guestsLinkedCount = 0, unmatchedGuestRows = 0, preservedGuestRows = 0;
    const skippedReasons = { missingBooking: 0, missingSuite: 0, identity: 0, missingNbid: 0 };
    const skipped = reason => { unmatchedGuestRows++; skippedReasons[reason]++; };
    const bookingMap = new Map(existingBookings.map(b => [String(b.nbid), b]));
    const resolveSuite = (cols, nbid) => {
      const raw = importCell(cols, roomIdx);
      const mapped = normalizeSuiteName(raw);
      const suites = bookingMap.get(String(nbid))?.suites || [];
      return mapped ? suites.find(s => s.name === mapped)?.name : (!raw && suites.length === 1 ? suites[0].name : null);
    };
    const roster = buildImportRoster(dataRows, parsedGuests, resolveSuite);
    const hasDetail = value => Boolean(value && !/^(none|no|n\/?a|not applicable|[-—])$/i.test(value.trim()));
    const addDistinct = (old, value) => !value ? old || "" : (!old ? value : ((`; ${old}; `).includes(`; ${value}; `) ? old : `${old}; ${value}`));
    const groups = new Map();
    for (const cols of dataRows) {
      if (/^(total|grand total|subtotal|count|average|report|printed)/i.test(String(cols[0] ?? "").trim())) continue;
      const nbid = extractNbidFromCell(cols[nbidIdx]);
      if (!nbid) { skipped("missingNbid"); continue; }
      const booking = bookingMap.get(String(nbid));
      if (!booking) { skipped("missingBooking"); continue; }
      if (!groups.has(booking)) groups.set(booking, []);
      groups.get(booking).push(cols);
    }

    let processed = 0;
    const total = [...groups.values()].reduce((n, rows) => n + rows.length, 0);
    const mergeBooking = async ([booking, rows]) => {
      const responseCache = new Map();
      const initialFields = new Map();
      const dirty = new Map();
      const existingGuestRooms = new Map();
      for (const suite of booking.suites || []) {
        const existing = await DataStore.getImportResponse(booking.nbid, suite.name);
        responseCache.set(suite.name, existing || { nbid: booking.nbid, suite: suite.name });
        initialFields.set(suite.name, new Set(Object.keys(existing || {}).filter(key => !importBlank(existing[key]))));
        for (let slot = 1; slot <= 4; slot++) {
          const key = importNameKey(existing?.[`Guest${slot}FullName`]);
          if (!key) continue;
          if (!existingGuestRooms.has(key)) existingGuestRooms.set(key, new Set());
          existingGuestRooms.get(key).add(suite.name);
        }
      }
      let bookingChanged = false;
      let linkedForBooking = 0;
      for (const cols of rows) {
        const clean = idx => importCell(cols, idx);
        const targetSuite = resolveSuite(cols, booking.nbid);
        const suite = (booking.suites || []).find(s => s.name === targetSuite);
        if (!suite) { skipped("missingSuite"); continue; }
        if (roster.conflicts.has(cols)) { skipped("identity"); continue; }
        const name = extractImportNameParts(cols, parsedGuests);
        const customerNumber = clean(customerNoIdx);
        const previouslyAssignedRooms = existingGuestRooms.get(importNameKey(name.fullName));
        if (previouslyAssignedRooms?.size && !previouslyAssignedRooms.has(targetSuite)) { skipped("identity"); continue; }
        let desiredSlot = roster.slots.get(cols);
        if (!name.fullName && !customerNumber) {
          const explicitLocal = parseInt(clean(parsedGuests.guestNumIdx).replace(/[^0-9]/g, ""),10);
          const roomCount = Number(suite.guestCount);
          if (!(explicitLocal >= 1 && explicitLocal <= 4) || (roomCount > 0 && explicitLocal > roomCount)) {
            skipped("identity"); continue;
          }
          // An anonymous partial guest sheet must not turn Guest #2 into Guest #1.
          desiredSlot = explicitLocal;
        }
        if (!desiredSlot) { skipped("identity"); continue; }
        if (!responseCache.has(targetSuite)) {
          const existing = await DataStore.getImportResponse(booking.nbid, targetSuite);
          responseCache.set(targetSuite, existing || { nbid: booking.nbid, suite: targetSuite });
          initialFields.set(targetSuite, new Set(Object.keys(existing || {}).filter(key => !importBlank(existing[key]))));
        }
        const response = responseCache.get(targetSuite);
        const initial = initialFields.get(targetSuite);
        const namedSlot = name.fullName ? [1,2,3,4].find(i => importNameKey(response[`Guest${i}FullName`]) === importNameKey(name.fullName)) : 0;
        const clientSlot = customerNumber ? [1,2,3,4].find(i => String(response[`Guest${i}CustomerNumber`] || "") === customerNumber && (!name.fullName || !response[`Guest${i}FullName`] || importNameKey(response[`Guest${i}FullName`]) === importNameKey(name.fullName))) : 0;
        if (namedSlot && clientSlot && namedSlot !== clientSlot) { skipped("identity"); continue; }
        const slot = namedSlot || clientSlot || desiredSlot;
        if(slot>suiteCapacity(targetSuite)){skipped("identity");continue;}
        const k = field => `Guest${slot}${field}`;
        // An existing person's position is not shifted. A conflicting source row is skipped.
        if (slot < 1 || slot > 4 || (response[k("FullName")] && name.fullName && importNameKey(response[k("FullName")]) !== importNameKey(name.fullName)) ||
          (response[k("CustomerNumber")] && customerNumber && String(response[k("CustomerNumber")]) !== customerNumber) ||
          [2,3,4].some(i => i <= slot && response[`HasGuest${i}`] === "No")) { skipped("identity"); continue; }

        let rowChanged = false;
        let responseChanged = false;
        const fill = (obj, field, value) => {
          if (fillImportField(obj, field, value)) {
            rowChanged = true;
            if (obj === booking || obj === suite) bookingChanged = true;
            else if (obj === response) responseChanged = true;
          }
        };
        // Multiple guests in a brand-new room may contribute to a field that
        // was empty at the start. Never append to text that already existed.
        const fillShared = (field, value) => {
          if (importBlank(value) || !hasDetail(value) || initial.has(field)) return;
          const combined = addDistinct(response[field], value);
          if (combined !== response[field]) { response[field] = combined; rowChanged = responseChanged = true; }
        };
        fill(response, "CheckInDate", booking.checkIn);
        fill(response, "CheckOutDate", booking.checkOut);
        const parts = namePartsForResponse(response, slot);
        fill(response, k("Prefix"), parts.prefix || name.prefix);
        fill(response, k("FirstName"), parts.firstName || name.firstName);
        fill(response, k("Surname"), parts.surname || name.surname);
        fill(response, k("FullName"), name.fullName);
        fill(response, k("CustomerNumber"), customerNumber);
        fill(response, k("Type"), guestType(clean(guestTypeIdx)) || clean(guestTypeIdx));
        for (let i = 2; i <= slot; i++) fill(response, `HasGuest${i}`, "Yes");
        fill(response, k("Nationality"), clean(countryIdx));
        fill(response, k("DOB"), strictImportBirthDate(cols[dobIdx]));
        const importHealth = (value, detailField, flagField, totalFlag) => {
          if (importBlank(value)) return;
          const detail = k(detailField), flag = k(flagField);
          if (response[flag] === "No" || response[totalFlag] === "No") return;
          if (hasDetail(value)) {
            // Explicit "None", "No" or other completed text is not blank.
            if (!importBlank(response[detail]) && !hasDetail(String(response[detail]))) return;
            fill(response, detail, value);
            fill(response, flag, "Yes");
            fill(response, totalFlag, "Yes");
          } else if (importBlank(response[detail])) {
            fill(response, flag, "No");
          }
        };
        importHealth(clean(dietIdx), "DietaryRequirements", "HasDiet", "HasDietaryPreferences");
        importHealth(clean(medIdx), "MedicalConditions", "HasMed", "HasMedicalConditions");
        fill(response, "PrimaryEmail", clean(emailIdx));
        fillShared("GuestContactNumbers", clean(phoneIdx));
        fillShared("ReasonsForStayOther", clean(interestsIdx));
        if (notesIdx !== interestsIdx) fillShared("SpecialOccasions", clean(notesIdx));
        const insurance = addDistinct(clean(insuranceIdx), [clean(insuranceProviderIdx), clean(insurancePolicyIdx)].filter(Boolean).join(" · "));
        if (!importBlank(response.FlightInDetails) && importBlank(response.ArrivalDetails)) {
          fill(response, "ArrivalDetails", response.FlightInDetails);
          initial.add("ArrivalDetails");
        }
        if (!importBlank(response.FlightOutDetails) && importBlank(response.DepartureDetails)) {
          fill(response, "DepartureDetails", response.FlightOutDetails);
          initial.add("DepartureDetails");
        }
        for (const [field, value] of [["InsuranceDetails", insurance], ["ArrivalDetails", clean(arrivalDetailsIdx)], ["DepartureDetails", clean(departureDetailsIdx)]]) {
          fill(response, k(field), value);
          fillShared(field, value);
        }
        for(const direction of FLIGHT_DIRECTIONS){
          const lower=direction.toLowerCase();
          const flightText=idx=>{const raw=clean(idx);return /^(?:tbc|tbd|unknown|pending|not known|not yet known|none|no|n\/?a|not applicable|[-—])$/i.test(raw)?'':raw;};
          const airline=flightText(parsedGuests[lower+'AirlineIdx']);
          const number=flightText(parsedGuests[lower+'NumberIdx']);
          const time=normalizeFlightTime(cols[parsedGuests[lower+'TimeIdx']]);
          const answer=clean(parsedGuests[lower+'UsedIdx']);
          const used=/^yes$/i.test(answer)||(!answer&&(airline||number||time))?'Yes':/^(no|no flight|n\/?a|not applicable)$/i.test(answer)?'No':'';
          fill(response,k(direction+'FlightUsed'),used);
          // Do not merge a new itinerary into a conflicting existing one.
          if(response[k(direction+'FlightUsed')]==='No')continue;
          const values={Airline:airline,FlightNumber:number,FlightTime:time};
          const conflicts=Object.entries(values).some(([key,value])=>value&&!importBlank(response[k(direction+key)])&&String(response[k(direction+key)]).toLowerCase()!==String(value).toLowerCase());
          if(!conflicts)for(const [key,value] of Object.entries(values))fill(response,k(direction+key),value);
        }
        const importedBed = normalizeImportBed(clean(bedIdx));
        const existingBed = response.RoomConfiguration || suite.bedConfig;
        fill(response, "RoomConfiguration", existingBed || importedBed);
        fill(suite, "bedConfig", existingBed || importedBed);
        if (!existingBed || !importedBed || normalizeImportBed(existingBed) === importedBed) fill(response, "RoomConfigurationDetails", clean(bedIdx));
        if (slot === 1) {
          fill(response, "CustomerNumber", customerNumber);
          fill(booking, "customerNumber", customerNumber);
          if (["Guest Name Pending", "Valued Guest", `${booking.agentName} Guest`].includes(booking.contactName) && name.fullName) {
            booking.contactName = name.fullName; bookingChanged = rowChanged = true;
          } else fill(booking, "contactName", name.fullName);
          if (name.fullName && importNameKey(booking.contactName) === importNameKey(name.fullName)) {
            fill(booking, "contactPrefix", name.prefix);
            fill(booking, "contactFirstName", name.firstName);
            fill(booking, "contactSurname", name.surname);
          }
        }
        fill(booking, "contactEmail", clean(emailIdx));
        fill(suite, "guestCount", roster.counts.get(roster.key(booking.nbid, targetSuite)) || slot);
        const counts = (booking.suites || []).map(s => Number(s.guestCount));
        if (counts.length && counts.every(count => Number.isFinite(count) && count > 0)) fill(booking, "guestCount", counts.reduce((a,b)=>a+b,0));
        if (!rowChanged) { preservedGuestRows++; continue; }
        if (responseChanged) {
          dirty.set(targetSuite,{response});
        }
        linkedForBooking++;
      }
      for(const [targetSuite,entry] of dirty){
        const assignedSuite=booking.suites.find(s=>s.name===targetSuite);
        for(const direction of FLIGHT_DIRECTIONS){
          const response=entry.response;
          const guests=[1,2,3,4].map(i=>Object.fromEntries(FLIGHT_FIELDS.map(key=>[key,response['Guest'+i+direction+key]])));
          const candidates=guests.filter(g=>g.FlightUsed==='Yes'||g.Airline||g.FlightNumber||g.FlightTime);
          if(response[direction+'FlightUsed']==='No')continue;
          if(candidates.length){
            // Use a single compatible guest itinerary (prefer the complete one). Do
            // not make a synthetic flight out of fields from different travellers.
            const keys=['Airline','FlightNumber','FlightTime'];
            const hasSuiteFields=keys.some(key=>!importBlank(response[direction+key]));
            const eq=(a,b)=>String(a).toLowerCase()===String(b).toLowerCase();
            const compatible=candidates.filter(g=>keys.every(key=>importBlank(response[direction+key])||importBlank(g[key])||eq(g[key],response[direction+key])) &&
              (!hasSuiteFields||getSuiteGuestCount(booking,targetSuite)===1||['Airline','FlightNumber'].some(key=>!importBlank(response[direction+key])&&!importBlank(g[key])&&eq(response[direction+key],g[key]))));
            const chosen=compatible.find(g=>g.Airline&&g.FlightTime)||compatible[0];
            fillImportField(response,direction+'FlightUsed','Yes');
            if(chosen){
              for(const key of ['Airline','FlightNumber','FlightTime'])fillImportField(response,direction+key,chosen[key]);
            }
          }else if(guests.slice(0,getSuiteGuestCount(booking,targetSuite)).every(g=>g.FlightUsed==='No')){
            fillImportField(response,direction+'FlightUsed','No');
          }
        }
        const completion=evaluateSuiteCompletion(booking,assignedSuite,entry.response);
        entry.isComplete=completion.status==='Complete';
        if(assignedSuite.status!==completion.status){assignedSuite.status=completion.status;bookingChanged=true;}
      }
      // Persist the suite assignment/status first, under the original booking version.
      // Responses are also guarded by their own versions.
      if (bookingChanged) {
        booking.updatedAt = now;
        booking.updatedBy = actorEmail;
        booking.auditLog = Array.isArray(booking.auditLog) ? booking.auditLog : [];
        booking.auditLog.push({ action: "Filled missing reservation fields from NightsBridge", by: actorEmail, at: now });
        await DataStore.saveImportBooking(booking);
      }
      for (const [targetSuite, { response, isComplete }] of dirty) {
        await DataStore.saveImportResponse(booking.nbid, targetSuite, response, isComplete);
      }
      guestsLinkedCount += linkedForBooking;
      processed += rows.length;
      progress(processed, total);
    };
    const batches = [...groups.entries()];
    const concurrency = DataStore.db ? 6 : 1;
    for (let i = 0; i < batches.length; i += concurrency) {
      const results = await Promise.allSettled(batches.slice(i, i + concurrency).map(mergeBooking));
      const failed = results.find(result => result.status === "rejected");
      if (failed) throw failed.reason;
    }
    return { guestsLinkedCount, unmatchedGuestRows, preservedGuestRows, skippedReasons };
  }

  function setImportStatus(message, kind = "progress") {
    const el = document.getElementById("nb_import_status");
    if (!el) return;
    el.textContent = message;
    el.hidden = !message;
    el.dataset.kind = kind;
  }

  async function processNightsBridgeImport() {
    if(!isStaffAdmin()){setImportStatus("NightsBridge imports are restricted to Administrators only.","error");alert("NightsBridge imports are restricted to Administrators only.");return;}
    if (State.clearInProgress || State.exportInProgress) { setImportStatus("Wait for the clear-bookings or export operation to finish.", "warning"); return; }
    if (State.importInProgress) return;
    State.importInProgress = true;
    const modal = document.getElementById("nightsBridgeModal");
    const button = document.getElementById("nb_import_button");
    const controls = modal?.querySelectorAll?.("input, textarea, select, button") || [];
    const previousDisabled = Array.from(controls, el => [el, el.disabled]);
    for (const [el] of previousDisabled) el.disabled = true;
    if (button) button.textContent = "Importing…";
    let stage = "Checking spreadsheet";
    const report = message => { stage = message; setImportStatus(message); };
    report(stage);
    try {
      await DataStore.authorizeImport();
      await runNightsBridgeImport(report);
    } catch (err) {
      console.error("[Kishindo] Import failed:", err);
      const detail = err?.message || (typeof err === "string" ? err : "Unknown database or network error");
      const code = err?.code ? ` (code ${err.code})` : "";
      setImportStatus(`Import stopped — ${stage}.
${detail}${code}
Some earlier records may already have been saved. Correct the issue, then retry the same spreadsheet; matching bookings are filled only where fields are blank.`, "error");
    } finally {
      State.importInProgress = false;
      for (const [el, wasDisabled] of previousDisabled) el.disabled = wasDisabled;
      if (button) button.textContent = "Import & Link Bookings";
    }
  }

  async function runNightsBridgeImport(report) {
    let parsedMaster = State.pendingParsedColumns;
    if (!parsedMaster) {
      let matrix = State.pendingImportMatrix;
      if (!matrix || !matrix.length) {
        const text = document.getElementById("nb_csv_textarea")?.value.trim();
        if (text) matrix = parseDelimitedTextToMatrix(text);
      }
      if (matrix && matrix.length) parsedMaster = detectNightsBridgeColumns(matrix);
    }

    let parsedGuest = State.pendingGuestParsedColumns;
    if (!parsedGuest) {
      let gMatrix = State.pendingGuestMatrix;
      if (!gMatrix || !gMatrix.length) {
        const gText = document.getElementById("nb_guest_csv_textarea")?.value.trim();
        if (gText) gMatrix = parseDelimitedTextToMatrix(gText);
      }
      if (gMatrix && gMatrix.length) parsedGuest = detectGuestSheetColumns(gMatrix);
    }

    if (!parsedMaster && !parsedGuest) {
      throw new Error("Please upload a NightsBridge Booking Summary (.xlsx / .csv) and/or a Linked Guest Details spreadsheet.");
    }

    if (parsedMaster) {
      if (parsedMaster.nbidIdx < 0 || parsedMaster.roomIdx < 0) {
        throw new Error("Map NBID and Room / Suite before importing. New bookings also require valid stay dates.");
      }
    }
    if (parsedGuest && parsedGuest.nbidIdx < 0) throw new Error("Map the Booking NBID in the linked guest spreadsheet.");
    report("Reading existing reservations…");
    const existingBookings = await DataStore.getImportBookings();
    let promotedGuestSheet = false;
    if (!parsedMaster && parsedGuest) {
      const known = new Map(existingBookings.map(b => [String(b.nbid), b]));
      const wantsMissingReservation = parsedGuest.dataRows.some(row => {
        const id = extractNbidFromCell(row[parsedGuest.nbidIdx]);
        const room = normalizeSuiteName(importCell(row, parsedGuest.roomIdx));
        const booking = known.get(id);
        return id && (!booking || (room && !booking.suites?.some(s => s.name === room)));
      });
      // A single complete NightsBridge workbook can be uploaded in either
      // field. Respect its selected guest mappings; only auto-detect stay dates.
      if (wantsMissingReservation && parsedGuest.rawHeaders?.length) {
        const masterCandidate = detectNightsBridgeColumns([parsedGuest.rawHeaders, ...parsedGuest.dataRows]);
        if (masterCandidate) {
          for (const key of Object.keys(parsedGuest)) {
            if (key.endsWith('Idx') && key !== 'headerRowIdx' && key in masterCandidate) masterCandidate[key] = parsedGuest[key];
          }
          if (masterCandidate.nbidIdx >= 0 && masterCandidate.roomIdx >= 0 &&
              masterCandidate.dataRows.some(row => resolveImportStay(row, masterCandidate))) {
            parsedMaster = masterCandidate;
            parsedGuest = null;
            promotedGuestSheet = true;
            report('Full reservation dates detected in the guest spreadsheet. Creating missing bookings and linking guests…');
          }
        }
      }
      if (!parsedMaster && !existingBookings.length) {
        throw new Error('No reservations exist yet. Upload a complete Booking Summary with NBID, Room, Arrival Date and Last Night (or Check-Out Date) in the upper field. A guest-only spreadsheet cannot create bookings without stay dates.');
      }
    }
    const usedPins = suitePinInventory(existingBookings);
    const changedBookings = new Map();
    let importedBookingsCount = 0;
    let importedRoomsCount = 0;
    let skippedCount = 0;
    let ignoredSummaryRows = 0;
    let invalidStayRows = 0;
    let invalidRoomRows = 0;
    const seenInBatch = new Set();
    const eligibleMasterRows = [];
    const newBookingIds = new Set();
    let filledBookingCount = 0;

    if (parsedMaster) {
      const {
        dataRows, nbidIdx, customerNoIdx, emailIdx, checkinIdx, checkoutIdx,
        roomIdx, totalPaxIdx, adultsIdx, childrenIdx, genericPaxIdx,
        statusIdx, agentIdx, agentEmailIdx, agentRefIdx, bedIdx
      } = parsedMaster;

      const roster = buildImportRoster(dataRows, parsedMaster, cols => normalizeSuiteName(importCell(cols, roomIdx)));
      const suitesByBooking = new Map();
      for (const cols of dataRows) {
        const id = extractNbidFromCell(cols[nbidIdx]), room = normalizeSuiteName(importCell(cols, roomIdx));
        if (!id || !room) continue;
        if (!suitesByBooking.has(id)) suitesByBooking.set(id, new Set());
        suitesByBooking.get(id).add(room);
      }
      for (const cols of dataRows) {
        const rawFirst = String(cols[0] ?? "").trim();
        if (/^(total|grand total|subtotal|count|average|report|printed)/i.test(rawFirst)) {
          ignoredSummaryRows++;
          continue;
        }

        const nbid = extractNbidFromCell(cols[nbidIdx]);
        if (!nbid) {
          ignoredSummaryRows++;
          continue;
        }

        const roomRaw = roomIdx !== -1 ? String(cols[roomIdx] ?? "").trim() : "";
        const suiteName = normalizeSuiteName(roomRaw);
        if (!suiteName) { invalidRoomRows++; continue; }
        const importedBed = normalizeImportBed(importCell(cols, bedIdx));
        const stay = resolveImportStay(cols, parsedMaster);
        const existingBooking = existingBookings.find(b => String(b.nbid) === String(nbid));
        if (!stay && !existingBooking) { invalidStayRows++; continue; }
        const { checkIn, checkOut, lastNight, nights } = stay || {};
        const sourceBookingDate=strictImportDate(importCell(cols,parsedMaster.bookingDateIdx));
        const bookingDate=sourceBookingDate&&sourceBookingDate<=kishindoToday()?sourceBookingDate:'';
        eligibleMasterRows.push(cols);

        const batchKey = `${nbid}_${suiteName.toLowerCase()}`;
        if (seenInBatch.has(batchKey)) {
          skippedCount++;
          continue;
        }
        seenInBatch.add(batchKey);

        const customerNumber = customerNoIdx !== -1 ? String(cols[customerNoIdx] ?? "").trim() : "";
        const nameParts = extractImportNameParts(cols, parsedMaster);
        const extractedName = nameParts.fullName;
        const agentRaw = agentIdx !== -1 ? String(cols[agentIdx] ?? "").trim() : "";
        const contactName = extractedName || (agentRaw ? `${agentRaw} Guest` : "Guest Name Pending");
        const contactEmail = emailIdx !== -1 ? String(cols[emailIdx] ?? "").trim() : "";


        let pax = 0;
        let sourceAdults=null,sourceChildren=null;
        if (adultsIdx !== -1 || childrenIdx !== -1) {
          const adults = adultsIdx !== -1 ? (parseInt(cols[adultsIdx], 10) || 0) : 0;
          const children = childrenIdx !== -1 ? (parseInt(cols[childrenIdx], 10) || 0) : 0;
          pax = adults + children;
          if(adultsIdx!==-1&&childrenIdx!==-1&&[cols[adultsIdx],cols[childrenIdx]].every(v=>String(v??'').trim()!=='')&&adults>=0&&children>=0){sourceAdults=adults;sourceChildren=children;}
        }
        if (pax <= 0) {
          if (totalPaxIdx !== -1) {
            pax = parseInt(cols[totalPaxIdx], 10) || 0;
          } else if (genericPaxIdx !== -1) {
            pax = parseInt(cols[genericPaxIdx], 10) || 0;
          }
        }
        const roomGuestCount = roster.counts.get(roster.key(nbid, suiteName)) || 0;
        const multiSuite = (suitesByBooking.get(nbid)?.size || 0) > 1 || (existingBooking?.suites?.length || 0) > 1;
        // The spreadsheet may repeat the NBID-wide pax count on every room row.
        // In a multi-room booking, count actual distinct people in this room.
        pax = multiSuite ? (roomGuestCount || 1) : Math.max(roomGuestCount, pax || 1);

        if(pax>suiteCapacity(suiteName)){invalidRoomRows++;continue;}
        const suiteTypes=!multiSuite&&sourceAdults!==null&&sourceAdults+sourceChildren===pax?{adultCount:sourceAdults,childCount:sourceChildren}:{};
        const rawStatus = statusIdx !== -1 ? String(cols[statusIdx] ?? "").toLowerCase() : "";
        const agentEmailRaw = agentEmailIdx !== -1 ? String(cols[agentEmailIdx] ?? "").trim() : "";
        const agentRef = agentRefIdx !== -1 ? String(cols[agentRefIdx] ?? "").trim() : "";

        const recognizedStage = normalizeBookingStage(rawStatus);
        const stage = recognizedStage === "Provisional" && !/provisional|quote|inquiry|enquiry|awaiting deposit|deposit due|pre.deposit/i.test(rawStatus)
          ? "Confirmed" : recognizedStage;
        const bookingType = agentRaw && !/direct|website/i.test(agentRaw) ? "Agent" : "Direct";

        if (existingBooking) {
          if (!Array.isArray(existingBooking.suites)) existingBooking.suites = [];
          let changed = fillMissingStay(existingBooking, stay);
          const fill = (obj, field, value) => { changed = fillImportField(obj, field, value) || changed; };
          if(bookingDate)fill(existingBooking, "bookingDate", bookingDate);
          fill(existingBooking, "customerNumber", customerNumber);
          fill(existingBooking, "contactEmail", contactEmail);
          if (rawStatus) fill(existingBooking, "stage", stage);
          if (agentRaw) fill(existingBooking, "bookingType", bookingType);
          if (existingBooking.bookingType === "Agent") {
            fill(existingBooking, "agentName", agentRaw);
            fill(existingBooking, "agentEmail", agentEmailRaw);
          }
          let suite = existingBooking.suites.find(s => s?.name?.toLowerCase() === suiteName.toLowerCase());
          if (!suite) {
            suite = { name: suiteName, pin: generatePin(nbid, usedPins), guestCount: pax, ...suiteTypes, extraBedCount:Math.max(0,pax-2), bedConfig: importedBed || "", status: "Pending" };
            existingBooking.suites.push(suite);
            importedRoomsCount++;
            changed = true;
          } else {
            fill(suite, "guestCount", pax);
            if(Number(suite.guestCount)===pax){for(const [key,value] of Object.entries(suiteTypes))fill(suite,key,value);}
            fill(suite, "bedConfig", importedBed);
            if (importBlank(suite.pin)) fill(suite, "pin", generatePin(nbid, usedPins));
            skippedCount++;
          }
          const counts = existingBooking.suites.map(s => Number(s.guestCount));
          if (counts.length && counts.every(n => n > 0 && Number.isFinite(n))) {
            const sum = counts.reduce((total,n)=>total+n,0);
            if (newBookingIds.has(nbid)) {
              if (existingBooking.guestCount !== sum) { existingBooking.guestCount = sum; changed = true; }
            } else fill(existingBooking, "guestCount", sum);
          }
          if (changed) {
            existingBooking.updatedAt = new Date().toISOString();
            existingBooking.updatedBy = window.KishindoApp.currentStaffEmail || "system";
            existingBooking.auditLog = Array.isArray(existingBooking.auditLog) ? existingBooking.auditLog : [];
            existingBooking.auditLog.push({ action: "Filled missing reservation fields from NightsBridge", by: existingBooking.updatedBy, at: existingBooking.updatedAt });
            changedBookings.set(String(existingBooking.nbid), existingBooking);
            if (!newBookingIds.has(nbid)) filledBookingCount++;
          }
          continue;
        }

        const pin = generatePin(nbid, usedPins);
        const suites = [
          { name: suiteName, pin, guestCount: pax, ...suiteTypes, extraBedCount:Math.max(0,pax-2), bedConfig: importedBed || "", status: "Pending" }
        ];

        const notesParts = [`Imported from NightsBridge (${agentRaw || "Direct"})`];
        if (agentRef) notesParts.push(`Agent Ref: ${agentRef}`);
        const actorEmail = window.KishindoApp.currentStaffEmail || "system";
        const now = new Date().toISOString();

        const record = {
          nbid,
          customerNumber,
          bookingType,
          agentName: bookingType === "Agent" ? agentRaw : "",
          agentEmail: bookingType === "Agent" ? agentEmailRaw : "",
          stage,
          contactName,
          contactPrefix: nameParts.prefix,
          contactFirstName: nameParts.firstName,
          contactSurname: nameParts.surname,
          contactEmail,
          checkIn,
          checkOut,
          lastNight,
          nights,
          guestCount: pax,
          ...(!multiSuite?suiteTypes:{}),
          suites,
          extras: "Conservation levies",
          ...(bookingDate?{bookingDate}:{}),
          depositDue: paymentDates({bookingDate,checkIn},kishindoToday()).depositDue,
          balanceDue: paymentDates({bookingDate,checkIn},kishindoToday()).balanceDue,
          notes: notesParts.join(" · "),
          createdBy: actorEmail,
          importedBy: actorEmail,
          updatedBy: actorEmail,
          createdAt: now,
          updatedAt: now,
          auditLog: [{ action: "Imported from NightsBridge", by: actorEmail, at: now }]
        };

        existingBookings.push(record);
        newBookingIds.add(nbid);
        changedBookings.set(String(record.nbid), record);
        importedBookingsCount++;
      }
    }

    if (parsedMaster && !eligibleMasterRows.length && !parsedGuest) {
      throw new Error(`No valid reservation rows found. ${invalidStayRows} invalid or missing stay dates; ${invalidRoomRows} missing or unrecognized suites; ${ignoredSummaryRows} blank/summary rows. Check the Last Night and Room mappings.`);
    }
    if (changedBookings.size) {
      report(`Saving 0 of ${changedBookings.size} reservations…`);
      await DataStore.saveImportBookings([...changedBookings.values()], (done, total) => report(`Saving ${done} of ${total} reservations…`));
    }
    let guestsLinkedCount = 0;
    let unmatchedGuestRows = 0;
    let preservedGuestRows = 0;
    const skippedReasons = {missingBooking:0, missingSuite:0, identity:0, missingNbid:0};
    const mergeReasons = result => { for (const key of Object.keys(skippedReasons)) skippedReasons[key] += result.skippedReasons?.[key] || 0; };
    if (parsedMaster) {
      report("Linking guest details from booking summary…");
      const result = await applyLinkedGuestSheet({ ...parsedMaster, dataRows: eligibleMasterRows }, existingBookings, (done, total) => report(`Linking booking summary guest rows: ${done} of ${total}…`));
      guestsLinkedCount += result.guestsLinkedCount;
      unmatchedGuestRows += result.unmatchedGuestRows;
      preservedGuestRows += result.preservedGuestRows;
      mergeReasons(result);
    }
    if (parsedGuest) {
      report("Linking optional guest spreadsheet…");
      const guestRes = await applyLinkedGuestSheet(parsedGuest, existingBookings, (done, total) => report(`Linking guest spreadsheet rows: ${done} of ${total}…`));
      guestsLinkedCount += guestRes.guestsLinkedCount;
      unmatchedGuestRows += guestRes.unmatchedGuestRows;
      preservedGuestRows += guestRes.preservedGuestRows;
      mergeReasons(guestRes);
    }

    report("Refreshing reservations dashboard…");
    await loadStaffDashboard();

    const summaryLines = ["NightsBridge Import Complete:"];
    if (promotedGuestSheet) summaryLines.push("Complete reservation spreadsheet detected in guest upload; missing bookings created.");
    if (parsedMaster) {
      summaryLines.push(`• ${importedBookingsCount} new reservation(s) imported`);
      summaryLines.push(`• ${importedRoomsCount} additional suite(s) allocated to existing reservations`);
      summaryLines.push(`• ${skippedCount} duplicate (NBID + room) existing suite allocations retained; only blank fields filled`);
      if (filledBookingCount) summaryLines.push(`• ${filledBookingCount} existing reservation row(s) had missing fields filled`);
      if (ignoredSummaryRows) summaryLines.push(`• ${ignoredSummaryRows} summary/blank row(s) ignored`);
      if (invalidStayRows) summaryLines.push(`• ${invalidStayRows} reservation row(s) skipped: missing or invalid stay dates`);
      if (invalidRoomRows) summaryLines.push(`• ${invalidRoomRows} row(s) skipped: unrecognized or missing suite`);
    }
    summaryLines.push(`• ${guestsLinkedCount} guest row(s) had missing fields filled`);
    if (preservedGuestRows) summaryLines.push(`• ${preservedGuestRows} guest row(s) already complete — existing information preserved`);
    if (skippedReasons.missingBooking) summaryLines.push(`• ${skippedReasons.missingBooking} guest row(s) skipped: NBID has no matching reservation. Import the Booking Summary first.`);
    if (skippedReasons.missingSuite) summaryLines.push(`• ${skippedReasons.missingSuite} guest row(s) skipped: missing or unmatched suite. Check the Room / Suite mapping.`);
    if (skippedReasons.identity) summaryLines.push(`• ${skippedReasons.identity} guest row(s) skipped: conflicting or missing guest identity. Check the name and Guest # mappings.`);
    if (skippedReasons.missingNbid) summaryLines.push(`• ${skippedReasons.missingNbid} guest row(s) skipped: missing NBID. Check the Booking ID mapping.`);
    const noChanges = !importedBookingsCount && !importedRoomsCount && !filledBookingCount && !guestsLinkedCount;
    if (noChanges) summaryLines[0] = unmatchedGuestRows || invalidStayRows || invalidRoomRows
      ? "No records imported. Review the specific skipped-row reasons below."
      : "No missing information was found. Existing records preserved.";
    if (invalidStayRows || invalidRoomRows || unmatchedGuestRows) summaryLines.push("Review the column mappings and skipped rows, then retry if needed.");
    setImportStatus(summaryLines.join("\n"), invalidStayRows || invalidRoomRows || unmatchedGuestRows ? "warning" : "success");
  }

  window.KishindoApp = {
    handleGuestLogin,
    formatGuestPinInput,
    handleStaffLogin,
    startGuestForm,
    nextFormStep,
    prevFormStep,
    openBookingDetail,
    closeBookingDetail,
    downloadCSV,
    downloadJSON,
    downloadMultiSheetExcel,
    openEditBookingModal,
    closeEditBookingModal,
    submitEditBooking,
    toggleCancelBooking,
    toggleCancelCurrentBooking,
    deleteBookingAction,
    openNightsBridgeModal,
    closeNightsBridgeModal,
    handleNightsBridgeFileInput,
    handleNightsBridgeTextInput,
    updateImportColMapping,
    handleNightsBridgeGuestFileInput,
    handleNightsBridgeGuestTextInput,
    updateGuestColMapping,
    processNightsBridgeImport,
    async clearDatabaseAction() {
      if (State.clearInProgress || State.importInProgress || State.exportInProgress) {
        alert("Please wait for the current booking operation to finish.");
        return;
      }
      State.clearInProgress = true;
      const button = document.getElementById("clearAllBookingsBtn");
      const status = document.getElementById("clearBookingsStatus");
      const report = (message, error = false) => {
        if (status) { status.hidden = false; status.textContent = message; status.style.color = error ? "var(--error-rust)" : "var(--charcoal-dark)"; }
      };
      if (button) button.disabled = true;
      try {
        const role = await DataStore.getUserRole();
        if (role !== "admin") throw new Error("Clearing all bookings is restricted to Administrators only.");
        const count = await DataStore.countBookingsForClear();
        const warnings = [
          `CLEAR ALL BOOKINGS FROM DATABASE?\n\nThis permanently removes all ${count} bookings and associated guest responses. Staff accounts will be preserved.`,
          "Are you REALLY sure? This cannot be undone.",
          "Last confirmation: Permanently clear all bookings now?"
        ];
        for (const warning of warnings) {
          if (confirm(warning) !== true) { report("Clear cancelled. Nothing was deleted."); return; }
        }
        report("Clearing bookings and verifying the database…");
        await DataStore.clearAllBookings();
        await loadStaffDashboard();
        if (State.staffBookings.length !== 0) throw new Error("Reservations remain in the database. The clear operation could not be verified.");
        await closeBookingDetail();
        report("All bookings and associated guest responses were cleared. Staff accounts were preserved.");
        alert("All bookings and guest pre-arrival responses have been cleared.");
      } catch (error) {
        const message = error?.message || String(error);
        report(`Clear failed or could not be verified: ${message}`, true);
        alert(`Clear failed or could not be verified: ${message}`);
        try { await loadStaffDashboard(); } catch (_) {}
      } finally {
        if (button) button.disabled = false;
        State.clearInProgress = false;
      }
    },
    printDocument,
    copyOpsSummary() {
      const txt = document.getElementById('opsSummaryOutput').textContent;
      copyTextToClipboard(txt, 'Operations Summary copied to clipboard!');
    },
    async copyEmailPreview() {
      const txt = document.getElementById('emailPreviewOutput').textContent;
      try {
        await window.ReservationEmailClipboard.copy(txt);
        alert('Formatted email copied to clipboard! Paste into Outlook using Keep Source Formatting.');
      } catch (error) {
        alert(error?.message || 'Could not copy formatted email. Please highlight and copy the email preview.');
      }
    },
    switchEmailTab(type) {
      document.querySelectorAll('.email-tab-btn').forEach(b => b.classList.toggle('active', b.dataset.type === type));
      const b = State.staffBookings.find(item => String(item.nbid) === String(State.selectedBookingNBID));
      if (b) updateEmailPreview(b, type);
    },
    switchAuthTab(role) {
      document.querySelectorAll('.auth-tab-btn').forEach(b => b.classList.toggle('active', b.dataset.role === role));
      document.getElementById('guestAuthTab').style.display = role === 'guest' ? 'block' : 'none';
      document.getElementById('staffAuthTab').style.display = role === 'staff' ? 'block' : 'none';
    },
    openNewBookingModal() {
      configureBookingStageControl('nb_stage','Provisional');
      const bookedOn=document.getElementById('nb_booking_date');
      if(bookedOn){bookedOn.value=kishindoToday();bookedOn.max=kishindoToday();}
      setupStaffOccupancy('nb');
      document.getElementById('newBookingModal').classList.add('active');
    },
    closeNewBookingModal() {
      document.getElementById('newBookingModal').classList.remove('active');
    },

    toggleFlightDetails(direction,show) {
      if(!['Inbound','Outbound'].includes(direction))return;
      State.formData[direction+'FlightUsed']=show?'Yes':'No';
      const fields=document.getElementById(direction.toLowerCase()+'FlightFields');
      if(fields)fields.style.display=show?'block':'none';
    },

    toggleVisitYear(guestNum, show) {
      State.formData[`Guest${guestNum}VisitedBefore`] = show ? "Yes" : "No";
      const el = document.getElementById(`visitYearGroup${guestNum}`);
      if (el) el.style.display = show ? "block" : "none";
      if (!show) {
        const inp = el?.querySelector("input");
        if (inp) { inp.value = ""; State.formData[`Guest${guestNum}VisitYear`] = ""; }
      }
    },
    toggleDietBox(guestNum, show) {
      State.formData[`Guest${guestNum}HasDiet`] = show ? "Yes" : "No";
      const el = document.getElementById(`dietDetailBox${guestNum}`);
      if (el) el.style.display = show ? "block" : "none";
      if (!show) {
        const txt = el?.querySelector("textarea");
        if (txt) { txt.value = ""; State.formData[`Guest${guestNum}DietaryRequirements`] = ""; }
      }
    },
    toggleMedBox(guestNum, show) {
      State.formData[`Guest${guestNum}HasMed`] = show ? "Yes" : "No";
      const el = document.getElementById(`medDetailBox${guestNum}`);
      if (el) el.style.display = show ? "block" : "none";
      if (!show) {
        const txt = el?.querySelector("textarea");
        if (txt) { txt.value = ""; State.formData[`Guest${guestNum}MedicalConditions`] = ""; }
      }
    },
    updateDynamicGuestNames,
    toggleGuestBlock(guestNum, show) {
      if(show && State.activeSession && guestNum>suiteCapacity(State.activeSession.suite))return;
      if(!show && State.activeSession && guestNum<=Math.min(suiteCapacity(State.activeSession.suite),getSuiteGuestCount(State.activeSession.booking,State.activeSession.suite))){
        show=true;
        alert('This guest is included in your reservation. Please contact Reservations if your guest count has changed.');
      }
      State.formData[`HasGuest${guestNum}`] = show ? "Yes" : "No";
      const optionsGrid = document.querySelector(`.options-grid[data-field="HasGuest${guestNum}"]`);
      optionsGrid?.querySelectorAll('.option-card').forEach(card => card.classList.remove('selected'));
      const choice = optionsGrid?.querySelector(`input[type="radio"][value="${show ? "Yes" : "No"}"]`);
      if (choice) {
        choice.checked = true;
        choice.closest('.option-card')?.classList.add('selected');
      }

      const block = document.getElementById(`guestBlock${guestNum}`);
      if (block) block.style.display = show ? "block" : "none";

      const dob = document.getElementById(`dobGroup${guestNum}`);
      if (dob) dob.style.display = show ? "block" : "none";

      const nat = document.getElementById(`natGroup${guestNum}`);
      if (nat) nat.style.display = show ? "block" : "none";

      const dietBlock = document.getElementById(`dietBlock${guestNum}`);
      if (dietBlock) dietBlock.style.display = show ? "block" : "none";

      const medBlock = document.getElementById(`medBlock${guestNum}`);
      if (medBlock) medBlock.style.display = show ? "block" : "none";

      // If hiding, also clear and collapse further guests
      if (!show) {
        for (let i = guestNum + 1; i <= 4; i++) {
          this.toggleGuestBlock(i, false);
        }
      }
      syncGuestFieldsVisibility();
    },
    handleSuiteSelectChange(idx) {
      const suiteEl = document.getElementById(`nb_suite_${idx}`);
      const bedEl = document.getElementById(`nb_bed_${idx}`);
      if (!suiteEl || !bedEl) return;
      if (!suiteEl.value) {
        bedEl.value = '— None —';
      } else {
        if (bedEl.value === '— None —') {
          bedEl.value = 'King Bed';
        }
      }
    },
    toggleNewBookingAgentFields() {
      const type = document.getElementById('nb_type')?.value;
      const fields = document.getElementById('nb_agent_fields');
      if (fields) fields.style.display = type === 'Agent' ? 'flex' : 'none';
    },
    toggleEditBookingAgentFields() {
      const type = document.getElementById('eb_type')?.value;
      const fields = document.getElementById('eb_agent_fields');
      if (fields) fields.style.display = type === 'Agent' ? 'flex' : 'none';
    },

    async openManageTeamModal() {
      const role = typeof DataStore.getUserRole === 'function' ? await DataStore.getUserRole() : window.KishindoApp.currentStaffRole;
      if (role !== 'admin') {
        alert('Access restricted to Administrators only.');
        return;
      }
      const modal = document.getElementById('manageTeamModal');
      if (modal) modal.classList.add('active');
      window.KishindoApp.setTeamUserStatus('');
      try {
        await window.KishindoApp.renderTeamMembersList();
      } catch (error) {
        window.KishindoApp.setTeamUserStatus(`Could not load team members: ${error?.message || 'Unknown database error.'}`, 'error');
      }
    },

    setTeamUserStatus(message, kind = 'info') {
      const status = document.getElementById('teamUserStatus');
      if (status) {
        status.hidden = !message;
        status.textContent = message;
        status.style.color = kind === 'error' ? '#a02626' : kind === 'success' ? '#34643b' : 'var(--charcoal-dark)';
        status.setAttribute('role', kind === 'error' ? 'alert' : 'status');
      }
    },

    closeManageTeamModal() {
      const modal = document.getElementById('manageTeamModal');
      if (modal) modal.classList.remove('active');
    },

    async renderTeamMembersList() {
      const container = document.getElementById('teamMembersListContainer');
      if (!container) return;
      container.textContent = 'Loading team members…';
      let users;
      try { users = await DataStore.getStaffUsers(); }
      catch (error) { container.textContent = 'Could not load team members.'; throw error; }
      const currentEmail = (window.KishindoApp.currentStaffEmail || '').toLowerCase();

      if (!users.length) {
        container.innerHTML = '<p style="color:var(--charcoal-muted);font-size:12px;">No team users registered.</p>';
        return;
      }

      container.innerHTML = `
        <table style="width:100%;border-collapse:collapse;font-size:12px;">
          <thead>
            <tr style="border-bottom:1px solid var(--border-light);text-align:left;color:var(--charcoal-muted);text-transform:uppercase;font-size:10px;letter-spacing:0.1em;">
              <th style="padding:8px 4px;">User</th>
              <th style="padding:8px 4px;">Email</th>
              <th style="padding:8px 4px;">Role</th>
              <th style="padding:8px 4px;text-align:right;">Action</th>
            </tr>
          </thead>
          <tbody>
            ${users.map(u => {
              const roleBadgeClass = u.role === 'admin' ? 'badge-confirmed' : 'badge-partial';
              const roleName = u.role === 'admin' ? 'Admin Role' : 'Anchor Role';
              const isSelf = u.email.toLowerCase() === currentEmail;
              return `
                <tr style="border-bottom:1px solid rgba(0,0,0,0.05);">
                  <td style="padding:10px 4px;font-weight:600;">${escapeImportHtml(u.name || 'Team Member')}</td>
                  <td style="padding:10px 4px;color:var(--charcoal-muted);">${escapeImportHtml(u.email)}</td>
                  <td style="padding:10px 4px;"><span class="badge-status ${roleBadgeClass}">${roleName}</span></td>
                  <td style="padding:10px 4px;text-align:right;">
                    ${isSelf ? '<span style="font-size:11px;color:var(--charcoal-muted);">(Current User)</span>' : `<button class="btn btn-danger btn-sm" style="padding:4px 8px;font-size:10px;" data-team-email="${escapeImportHtml(u.email)}">Remove</button>`}
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      `;
      container.querySelectorAll('[data-team-email]').forEach(button => {
        button.addEventListener('click', () => window.KishindoApp.deleteTeamUserAction(button.dataset.teamEmail));
      });
    },

    async submitAddTeamUser() {
      if (this.teamUserSaving) return;
      const nameEl = document.getElementById('team_user_name');
      const emailEl = document.getElementById('team_user_email');
      const passwordEl = document.getElementById('team_user_password');
      const roleEl = document.getElementById('team_user_role');
      const button = document.getElementById('createTeamUserBtn');
      const name = nameEl?.value.trim() || '';
      const email = emailEl?.value.trim().toLowerCase() || '';
      const password = passwordEl?.value || '';
      const role = roleEl?.value;
      const status = (message, kind) => this.setTeamUserStatus(message, kind);

      if (this.currentStaffRole !== 'admin') {
        status('Administrator access is required to add team members.', 'error');
        return;
      }
      if (!name || name.length > 120) {
        status('Enter the full name (1 to 120 characters).', 'error'); return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        status('Enter a valid email address.', 'error'); return;
      }
      if (password.length < 8) {
        status('Password is too short. Use at least 8 characters.', 'error'); return;
      }
      if (!['admin', 'anchor'].includes(role)) {
        status('Choose the Admin or Anchor role.', 'error'); return;
      }

      this.teamUserSaving = true;
      if (button) { button.disabled = true; button.textContent = 'Saving…'; }
      status('Checking existing staff account…');
      let saved = false;
      try {
        const existing = await DataStore.getStaffUser(email);
        let allowUpdate = false;
        if (existing) {
          if (confirm(`A team member with this email already exists (${existing.role.toUpperCase()}). Replace their name, password and role?`) !== true) {
            status('Cancelled. The existing team member was not changed.');
            return;
          }
          allowUpdate = true;
        }
        status(allowUpdate ? 'Updating team member…' : 'Creating team member…');
        await DataStore.saveStaffUser({
          name, email, role, password, allowUpdate,
          createdBy: this.currentStaffEmail || 'admin',
          createdAt: new Date().toISOString()
        });
        saved = true;
        if (nameEl) nameEl.value = '';
        if (emailEl) emailEl.value = '';
        if (passwordEl) passwordEl.value = '';
        try {
          await this.renderTeamMembersList();
          status(`Team member ${allowUpdate ? 'updated' : 'created'} successfully: ${name} (${role.toUpperCase()}).`, 'success');
        } catch (error) {
          status(`Team member was saved, but the team list could not refresh: ${error?.message || 'Unknown error.'} Close and reopen Manage Team to check.`, 'error');
        }
      } catch (error) {
        status(`Could not ${saved ? 'refresh' : 'save'} team member: ${error?.message || 'Unknown error.'}`, 'error');
      } finally {
        this.teamUserSaving = false;
        if (button) { button.disabled = false; button.textContent = 'Create Team User'; }
      }
    },

    async deleteTeamUserAction(email) {
      if (confirm(`Remove access for team user ${email}?`) !== true) return;
      try {
        this.setTeamUserStatus('Removing team member…');
        await DataStore.deleteStaffUser(email);
        await this.renderTeamMembersList();
        this.setTeamUserStatus('Team member removed successfully.', 'success');
      } catch (error) {
        this.setTeamUserStatus(`Could not remove team member: ${error?.message || 'Unknown error.'}`, 'error');
      }
    },

    async handleStaffLoginEmail() {
      State.staffAuthRestore=(State.staffAuthRestore||0)+1;
      const email = document.getElementById('staffEmail')?.value.trim().toLowerCase();
      const pw = document.getElementById('staffPassword')?.value;
      const errEl = document.getElementById('staffAuthError');
      if (errEl) errEl.textContent = '';

      if (!email || !pw) {
        if (errEl) errEl.textContent = 'Please enter both email and password.';
        return;
      }

      let role;
      let displayName;
      const localDevelopment = DataStore.isLocalDevelopment();
      const supabaseAvailable = DataStore.isSupabaseConfigured() && DataStore.auth;

      if (supabaseAvailable) {
        try {
          const { data: { user }, error: signInError } = await DataStore.auth.signInWithPassword({
            email,
            password: pw
          });
          if (signInError) {
            if (signInError.code === 'invalid_credentials') {
              let message = 'Email address or password is incorrect.';
              try {
                const response = await fetch('/api/staff/login-error', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ email })
                });
                const result = await response.json();
                if (response.ok || response.status === 429) {
                  message = typeof result.message === 'string' ? result.message : message;
                }
              } catch {
                // A diagnostic failure must not misidentify a valid account.
              }
              throw new Error(message);
            }
            if (signInError.code === 'email_not_confirmed') {
              throw new Error('Please confirm your email address before signing in.');
            }
            if (signInError.status === 429) {
              throw new Error('Too many sign-in attempts. Please wait and try again.');
            }
            throw signInError;
          }
          if (!user) throw new Error('Sign-in did not return a user.');

          const userRec = await DataStore.getStaffUser(email);
          role = userRec?.role;
          if (!['admin', 'anchor'].includes(role)) {
            const { error: signOutError } = await DataStore.auth.signOut();
            if (signOutError) console.error('[Kishindo] Supabase sign-out failed:', signOutError);
            if (errEl) errEl.textContent = 'This account has not been granted staff access.';
            return;
          }
          displayName = user.user_metadata?.name || userRec.name || email;
        } catch (e) {
          if (errEl) errEl.textContent = e.message || 'Login failed. Please check your staff credentials.';
          return;
        }
      } else if (localDevelopment) {
        const localUsers = await DataStore.getStaffUsers();
        const match = localUsers.find(u => u.email.toLowerCase() === email.toLowerCase());
        if (!match) {
          if (errEl) errEl.textContent = 'Account does not exist.';
          return;
        }
        if (!match.password || pw !== match.password) {
          if (errEl) errEl.textContent = 'Password is incorrect.';
          return;
        }
        role = match.role;
        displayName = match.name || email;
      } else {
        if (errEl) errEl.textContent = 'Staff sign-in is unavailable until Supabase Authentication is configured.';
        return;
      }

      // The SDK keeps the verified session on refresh. Only explicit logout,
      // expiry/revocation or lack of staff access should clear it.
      const passwordInput=document.getElementById('staffPassword');if(passwordInput)passwordInput.value='';
      await activateStaff(email,role,displayName,false);
    },

    async handleForgotPassword() {
      const emailInput = document.getElementById('staffEmail');
      const currentVal = emailInput ? emailInput.value.trim() : '';
      const email = prompt("Enter your staff email address to receive a password reset link:", currentVal || "reservations@kishindowild.com");
      if (!email) return;

      if (!DataStore.isSupabaseConfigured() || !DataStore.auth) {
        alert('Password reset is unavailable until Supabase Authentication is configured.');
        return;
      }

      try {
        const { error } = await DataStore.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: new URL('/staff.html', window.location.origin).href
        });
        if (error) throw error;
        alert(`A password reset link has been dispatched to ${email.trim()}.\nPlease check your inbox and follow the instructions to set your new password.`);
      } catch (err) {
        alert(`Could not send the password reset email: ${err.message}`);
      }
    },

    async updateStaffPassword() {
      const password = document.getElementById('newStaffPassword')?.value || '';
      const confirmation = document.getElementById('confirmStaffPassword')?.value || '';
      const errorEl = document.getElementById('passwordRecoveryError');
      if (errorEl) errorEl.textContent = '';
      if (password.length < 8) {
        if (errorEl) errorEl.textContent = 'Use a password with at least 8 characters.';
        return;
      }
      if (password !== confirmation) {
        if (errorEl) errorEl.textContent = 'The passwords do not match.';
        return;
      }
      if (!DataStore.auth) {
        if (errorEl) errorEl.textContent = 'Password recovery is unavailable because Supabase is not configured.';
        return;
      }

      const { error } = await DataStore.auth.updateUser({ password });
      if (error) {
        if (errorEl) errorEl.textContent = error.message;
        return;
      }
      const { error: signOutError } = await DataStore.auth.signOut();
      if (signOutError) {
        console.error('[Kishindo] Supabase sign-out failed after password update:', signOutError);
        if (errorEl) errorEl.textContent = 'Password was updated, but sign-out failed. Please close this page and sign in again.';
        return;
      }
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
      showScreen('staffAuthScreen');
      alert('Your password has been updated. Sign in with your new password.');
    },

    async submitNewBooking() {
      const nbid = document.getElementById('nb_nbid').value.trim();
      const customerNumber = document.getElementById('nb_customer_no')?.value?.trim() || '';
      const type = document.getElementById('nb_type').value;
      const agentName = document.getElementById('nb_agent_name')?.value?.trim() || '';
      const agentEmail = document.getElementById('nb_agent_email')?.value?.trim() || '';
      const contact = document.getElementById('nb_contact').value.trim();
      const email = document.getElementById('nb_email').value.trim();
      const checkIn = document.getElementById('nb_checkin').value;
      const checkOut = document.getElementById('nb_checkout').value;
      const guests = parseInt(document.getElementById('nb_guests').value, 10) || 2;
      const stage = document.getElementById('nb_stage').value;
      if(!isStaffAdmin()&&normalizeBookingStage(stage)==='Cancelled'){alert('Cancelling reservations is restricted to Administrators only.');return;}
      const extras = document.getElementById('nb_extras').value;

      if (!nbid || !contact || !checkIn || !checkOut) {
        alert('Please complete all required booking fields.');
        return;
      }

      let suites;
      try {
        const inventory = await DataStore.getBookings();
        if (inventory.some(b => String(b.nbid) === String(nbid))) throw new Error('This NBID already exists. Edit that reservation instead.');
        const candidates = [];
        for (let i = 1; i <= 4; i++) {
          const sName = document.getElementById(`nb_suite_${i}`)?.value;
          if (!sName) continue;
          const sBed = document.getElementById(`nb_bed_${i}`)?.value;
          candidates.push({ name:sName, ...readStaffOccupancy('nb',i,sName), pin:document.getElementById(`nb_pin_${i}`)?.value.trim() || '', bedConfig:sBed === '— None —' ? 'King Bed' : sBed, status:'Pending' });
        }
        if (!candidates.length) throw new Error('Please assign at least one suite.');
        suites = allocateSuitePins(nbid, candidates, suitePinInventory(inventory));
      } catch (error) {
        alert(error.message || 'Unable to allocate unique suite PINs. Please retry.');
        return;
      }

      const ciDate = new Date(checkIn);
      const coDate = new Date(checkOut);
      const nights = Math.max(1, Math.round((coDate - ciDate) / (1000 * 60 * 60 * 24)));
      
      const bookingDate=strictImportDate(document.getElementById('nb_booking_date')?.value)||kishindoToday();
      if(bookingDate>kishindoToday()){alert('Booking date cannot be in the future.');return;}
      const deadlines=paymentDates({bookingDate,checkIn});

      const actorEmail = window.KishindoApp.currentStaffEmail || 'system';
      const now = new Date().toISOString();

      const newBooking = {
        nbid,
        customerNumber,
        bookingType: type,
        agentName,
        agentEmail,
        stage: normalizeBookingStage(stage),
        contactName: contact,
        contactEmail: email,
        checkIn,
        checkOut,
        nights,
        guestCount: guests,
        suites,
        extras,
        bookingDate,
        depositDue: deadlines.depositDue,
        balanceDue: deadlines.balanceDue,
        createdBy: actorEmail,
        updatedBy: actorEmail,
        createdAt: now,
        updatedAt: now,
        auditLog: [{ action: 'Created Reservation', by: actorEmail, at: now }]
      };
      newBooking.guestCount=suites.reduce((n,s)=>n+s.guestCount,0);
      newBooking.adultCount=suites.reduce((n,s)=>n+s.adultCount,0);
      newBooking.childCount=suites.reduce((n,s)=>n+s.childCount,0);

      try { await DataStore.saveBooking(newBooking); }
      catch (error) { alert(`Booking could not be saved: ${error?.message || 'Database error.'}`); return; }
      this.closeNewBookingModal();
      await loadStaffDashboard();
      alert(`Booking ${nbid} created with suites: ${suites.map(s => s.name + ' (PIN: ' + s.pin + ')').join(', ')}`);
    },
    async logout() {
      if(State.activeSession&&State.currentScreen==='guestFormScreen'){
        // Flush the current page before deleting the guest session/token.
        if(!await runGuestFormAction(()=>saveCurrentStepFields()))return;
      }
      clearGuestAutosaveTimer();
      State.guestAutosaveAgain=false;
      State.activeSession = null;
      State.formData = {};
      State.staffBookings=[];
      State.staffAuthRestore=(State.staffAuthRestore||0)+1;State.staffDashboardLoad=(State.staffDashboardLoad||0)+1;State.selectedBookingNBID=null;
      State.staffDetailLoad=(State.staffDetailLoad||0)+1;
      State.staffCompletion=new Map();
      State.staffResponseCache=new Map();
      State.showMissingFields=false;
      resetGuestFormFields();
      DataStore.guestSession = false;
      DataStore.guestToken = null;
      sessionStorage.removeItem('kishindo_guest_token');
      window.KishindoApp.currentStaffRole = null;
      window.KishindoApp.currentStaffEmail = null;
      window.KishindoApp.currentStaffName = null;
      const importBtn=document.getElementById('importNightsBridgeBtn');if(importBtn)importBtn.style.display='none';
      if(DataStore.auth&&document.getElementById('staffAuthScreen')){const {error}=await DataStore.auth.signOut({scope:'local'});if(error)console.error('[Kishindo] Supabase sign-out failed:',error);}
      staffHistory(null,'replace');
      document.querySelectorAll('.pin-box').forEach(b => b.value = '');
      if (document.getElementById('staffAuthScreen')) {
        const rolePill = document.getElementById('staffUserRolePill');
        if (rolePill) rolePill.style.display = 'none';
        const logoutBtn = document.getElementById('headerLogoutBtn');
        if (logoutBtn) logoutBtn.style.display = 'none';
        showScreen('staffAuthScreen');
      } else {
        showScreen('authScreen');
      }
    }
  };

})();
