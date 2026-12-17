// İki kişilik oda bağlantısı (PeerJS / WebRTC, sunucusuz).
// Odayı açan "ev sahibi" olur; davet linkiyle gelen "misafir" ona bağlanır.
// Kullanım:
//   const room = new Room('puzzle', { onMessage, onPeerJoin, onPeerLeave, onStatus });
//   room.start(); room.send({ t: 'x', ... });

const PREFIX = 'ikili-oyunlar-v1-';
const PEER_OPTS = {
  debug: 0,
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:global.stun.twilio.com:3478' },
    ],
  },
};

function randomId(len = 6) {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  let s = '';
  const arr = crypto.getRandomValues(new Uint8Array(len));
  for (const b of arr) s += abc[b % abc.length];
  return s;
}

export class Room {
  constructor(game, handlers = {}) {
    this.game = game;
    this.h = handlers;
    this.peer = null;
    this.conn = null;
    this.isHost = false;
    this.roomId = null;
    this._retryTimer = null;
    this._idRetries = 0;
  }

  start() {
    // Kalp atışı: 7 sn ses gelmezse bağlantıyı kopmuş say (sayfa yenileme vb.)
    setInterval(() => {
      if (!this.connected) return;
      this.send({ t: '_ping' });
      if (Date.now() - this._lastRx > 7000) {
        const c = this.conn;
        try { c.close(); } catch (_) {}
        if (this.conn === c) this._lost(c);
      }
    }, 2000);
    const url = new URL(location.href);
    let id = url.searchParams.get('oda');
    if (!id) {
      id = randomId();
      sessionStorage.setItem('ikili-host-' + id, '1');
      url.searchParams.set('oda', id);
      history.replaceState(null, '', url);
    }
    this.roomId = id;
    // sessionStorage sekmeye özel: sayfayı yenileyen ev sahibi ev sahibi kalır,
    // linki başka sekmede/bilgisayarda açan misafir olur.
    this.isHost = sessionStorage.getItem('ikili-host-' + id) === '1';
    this.isHost ? this._startHost() : this._startGuest();
  }

  get inviteLink() {
    const u = new URL(location.href);
    u.search = '';
    u.hash = '';
    u.searchParams.set('oda', this.roomId);
    return u.toString();
  }

  get connected() {
    return !!(this.conn && this.conn.open);
  }

  send(msg) {
    if (this.connected) {
      try { this.conn.send(msg); } catch (e) { console.warn('send', e); }
    }
  }

  _status(s, extra) {
    this.h.onStatus && this.h.onStatus(s, extra);
  }

  _startHost() {
    this._status('connecting');
    const peer = new Peer(PREFIX + this.game + '-' + this.roomId, PEER_OPTS);
    this.peer = peer;
    peer.on('open', () => { this._idRetries = 0; this._status('waiting'); });
    peer.on('connection', (c) => {
      // İki kişilik oda: yeni gelen bağlantı eskisinin yerine geçer
      // (misafir sayfayı yenilediğinde eski bağlantı bir süre açık görünebilir).
      const old = this.conn;
      this._attach(c, () => { if (old && old !== c) { this.conn = c; try { old.close(); } catch (_) {} } });
    });
    peer.on('disconnected', () => { if (!peer.destroyed) peer.reconnect(); });
    peer.on('error', (e) => {
      if (e.type === 'unavailable-id' && this._idRetries < 15) {
        // Sayfa yenilendiyse eski bağlantı birkaç saniye kimliği tutabilir.
        this._idRetries++;
        this._status('connecting');
        peer.destroy();
        setTimeout(() => this._startHost(), 2000);
      } else {
        this._status('error', e.type);
      }
    });
  }

  _startGuest() {
    this._status('connecting');
    const peer = new Peer(undefined, PEER_OPTS);
    this.peer = peer;
    peer.on('open', () => this._dial());
    peer.on('disconnected', () => { if (!peer.destroyed) peer.reconnect(); });
    peer.on('error', (e) => {
      if (e.type === 'peer-unavailable') {
        this._status('host-missing');
        this._scheduleDial();
      } else {
        this._status('error', e.type);
        if (e.type === 'network' || e.type === 'server-error') this._scheduleDial();
      }
    });
  }

  _scheduleDial(ms = 3000) {
    clearTimeout(this._retryTimer);
    this._retryTimer = setTimeout(() => this._dial(), ms);
  }

  _dial() {
    if (this.connected || !this.peer || this.peer.destroyed) return;
    if (this.peer.disconnected) { this.peer.reconnect(); this._scheduleDial(); return; }
    this._status('connecting');
    if (this._pending && !this._pending.open) { try { this._pending.close(); } catch (_) {} }
    const c = this.peer.connect(PREFIX + this.game + '-' + this.roomId, { reliable: true });
    this._pending = c;
    this._attach(c);
    setTimeout(() => {
      if (this._pending === c && !c.open) { try { c.close(); } catch (_) {} this._scheduleDial(0); }
    }, 10000);
  }

  _attach(c, beforeOpen) {
    c.on('open', () => {
      beforeOpen && beforeOpen();
      this.conn = c;
      this._lastRx = Date.now();
      this._status('connected');
      this.h.onPeerJoin && this.h.onPeerJoin();
    });
    c.on('data', (m) => {
      if (this.conn === c) this._lastRx = Date.now();
      if (m && m.t === '_ping') return;
      this.h.onMessage && this.h.onMessage(m);
    });
    c.on('close', () => this._lost(c));
    c.on('error', () => this._lost(c));
  }

  _lost(c) {
    if (this.conn !== c) return;
    this.conn = null;
    this.h.onPeerLeave && this.h.onPeerLeave();
    this._status(this.isHost ? 'waiting' : 'host-missing');
    if (!this.isHost) this._scheduleDial(1500);
  }
}

export function playerName() {
  let n = localStorage.getItem('ikili-isim');
  return n || '';
}

export function setPlayerName(n) {
  localStorage.setItem('ikili-isim', n);
}
