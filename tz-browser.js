// tz-browser.js — the dashboard's half of the timezone rule.
//
// Every schedule and every time in an event belongs to the VENUE's clock, not
// to whichever timezone the organizer's laptop happens to be in. This file is
// loaded by every dashboard page that edits a time (program, tickets, surveys,
// WhatsApp, admin), replacing the five near-identical copies of
// `isoToLocal`/`toLocal`/`toLocalInput` that each read the browser's own zone
// and so showed — and saved — the wrong hour for anyone working away from the
// venue.
//
// It only ever converts ONE way: an instant -> what the venue's clock reads,
// for display. The other direction (what the organizer typed -> an instant) is
// never done here. Pages send the typed string as `<field>_local` and the
// server resolves it with Postgres' AT TIME ZONE — see tz.js for why browser
// JavaScript cannot get that right across a DST changeover.
(function () {
  var DASH = '/dashboard/api';
  var cache = {};   // eventId -> timezone

  function parts(iso, tz) {
    var d = new Date(iso);
    if (isNaN(d)) return null;
    var out = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(d).reduce(function (a, p) { a[p.type] = p.value; return a; }, {});
    // Some engines render midnight as hour '24' in a 24-hour format.
    if (out.hour === '24') out.hour = '00';
    return out;
  }

  window.EvenTz = {
    // The event's timezone, fetched once and remembered for the tab. Pages call
    // this in their init and pass the result to the formatters below; it is not
    // held as hidden global state, so nothing renders a date before the zone it
    // should render it in is known.
    load: function (eventId) {
      if (!eventId) return Promise.resolve('UTC');
      if (cache[eventId]) return Promise.resolve(cache[eventId]);
      var stored = null;
      try { stored = sessionStorage.getItem('evtz-' + eventId); } catch (e) {}
      if (stored) { cache[eventId] = stored; return Promise.resolve(stored); }
      return fetch(DASH + '/events', { credentials: 'include' })
        .then(function (r) { return r.ok ? r.json() : []; })
        .then(function (all) {
          var ev = (all || []).filter(function (e) { return e.id === eventId; })[0];
          var tz = (ev && ev.timezone) || 'UTC';
          cache[eventId] = tz;
          try { sessionStorage.setItem('evtz-' + eventId, tz); } catch (e) {}
          return tz;
        })
        // A failed lookup must not stop a page rendering. UTC is wrong-but-
        // visible rather than blank, and the next load retries.
        .catch(function () { return 'UTC'; });
    },

    // Editing the event's own timezone has to invalidate this, or the settings
    // page keeps formatting against the zone it just replaced.
    forget: function (eventId) {
      delete cache[eventId];
      try { sessionStorage.removeItem('evtz-' + eventId); } catch (e) {}
    },

    // An instant -> 'YYYY-MM-DDTHH:MM' for <input type="datetime-local">.
    toInput: function (iso, tz) {
      if (!iso) return '';
      var p = parts(iso, tz);
      return p ? p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute : '';
    },

    // An instant -> 'YYYY-MM-DD' for <input type="date">.
    toDateInput: function (iso, tz) {
      if (!iso) return '';
      var p = parts(iso, tz);
      return p ? p.year + '-' + p.month + '-' + p.day : '';
    },

    // An instant -> something to read, on the venue's clock. Same options as
    // toLocaleString; the timezone is filled in for you.
    fmt: function (iso, tz, opts) {
      if (!iso) return '';
      var d = new Date(iso);
      if (isNaN(d)) return '';
      var o = { timeZone: tz || 'UTC' };
      for (var k in (opts || {})) o[k] = opts[k];
      try { return d.toLocaleString(undefined, o); } catch (e) { return ''; }
    },

    // For the hint every one of these fields should carry, so an organizer in
    // another country knows whose clock they are typing on.
    label: function (tz) { return 'Venue time (' + (tz || 'UTC') + ')'; },

    // <option> markup for a timezone picker, from the browser's own IANA
    // database rather than a list checked into this repo that would be wrong
    // the next time a country moves its clocks. `selected` wins; with nothing
    // selected it defaults to wherever the person picking is sitting, which for
    // most events is the venue's country and is one dropdown away when it isn't.
    //
    // The short fallback covers browsers too old for supportedValuesOf: they
    // can still pick the common zones, and the field is never empty.
    zoneOptions: function (selected) {
      var zones = [];
      try { zones = Intl.supportedValuesOf('timeZone'); } catch (e) {}
      if (!zones.length) {
        zones = ['UTC', 'Africa/Cairo', 'Asia/Riyadh', 'Asia/Dubai', 'Asia/Qatar', 'Asia/Kuwait',
                 'Asia/Amman', 'Asia/Beirut', 'Europe/London', 'Europe/Paris', 'Europe/Berlin',
                 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Asia/Singapore'];
      }
      var here = selected;
      if (!here) { try { here = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) {} }
      here = here || 'UTC';
      if (zones.indexOf(here) < 0) zones = [here].concat(zones);

      var now = new Date();
      function offset(tz) {
        // The zone's current UTC offset, so "Africa/Cairo" reads as something a
        // human can sanity-check against their own clock.
        try {
          var s = new Intl.DateTimeFormat('en', { timeZone: tz, timeZoneName: 'shortOffset' }).format(now);
          var m = s.match(/GMT[+-]?\d*(:\d+)?/);
          return m ? ' (' + m[0] + ')' : '';
        } catch (e) { return ''; }
      }
      return zones.map(function (z) {
        return '<option value="' + z + '"' + (z === here ? ' selected' : '') + '>'
             + z.replace(/_/g, ' ') + offset(z) + '</option>';
      }).join('');
    },
  };
})();
