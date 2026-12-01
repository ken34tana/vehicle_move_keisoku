// センサーまわり：加速度センサー、傾きセンサー、GPS、画面を消さない機能（Wake Lock）

// ---- 加速度センサーの許可（iOS はボタンを押した瞬間に呼ぶ必要がある） ----
// ボタンの処理の中で、await を挟まずにすぐ呼ぶこと
export function requestMotionPermission() {
  const asks = [];
  if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
    asks.push(DeviceMotionEvent.requestPermission());
  }
  if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
    asks.push(DeviceOrientationEvent.requestPermission().catch(() => 'denied'));
  }
  if (asks.length === 0) return Promise.resolve('granted'); // 許可の仕組みが無い端末
  return Promise.all(asks).then((r) => (r[0] === 'granted' ? 'granted' : 'denied'));
}

// ---- 加速度センサー ----
// onSample(t 秒, [x,y,z] m/s², interval 秒) を呼ぶ
export class Motion {
  constructor(onSample) {
    this.onSample = onSample;
    this.beta = null;
    this.gamma = null;
    this.count = 0;
    this.running = false;
    this._m = (e) => {
      const a = e.accelerationIncludingGravity;
      if (!a || a.x == null) return;
      this.count++;
      const t = (e.timeStamp || performance.now()) / 1000;
      this.onSample(t, [a.x, a.y, a.z], e.interval ? (e.interval > 1 ? e.interval / 1000 : e.interval) : null);
    };
    this._o = (e) => {
      if (e.beta == null) return;
      this.beta = e.beta;
      this.gamma = e.gamma;
    };
  }
  start() {
    if (this.running) return;
    this.running = true;
    window.addEventListener('devicemotion', this._m);
    window.addEventListener('deviceorientation', this._o);
  }
  stop() {
    this.running = false;
    window.removeEventListener('devicemotion', this._m);
    window.removeEventListener('deviceorientation', this._o);
  }
}

// ---- GPS ----
// onFix({ t: 秒（届いた時刻）, fixMs: 測位時刻, lat, lon, speed: m/s か null, acc: m })
// onError(文言)
export class Gps {
  constructor(onFix, onError) {
    this.onFix = onFix;
    this.onError = onError;
    this.id = null;
  }
  start() {
    if (this.id != null) return;
    if (!('geolocation' in navigator)) {
      this.onError('この端末では GPS が使えません');
      return;
    }
    this.id = navigator.geolocation.watchPosition(
      (p) => {
        const c = p.coords;
        this.onFix({
          t: performance.now() / 1000,
          fixMs: p.timestamp,
          lat: c.latitude,
          lon: c.longitude,
          speed: c.speed == null || c.speed < 0 ? null : c.speed,
          acc: c.accuracy,
        });
      },
      (err) => {
        const msg =
          err.code === 1
            ? '位置情報の利用が許可されていません（設定 → プライバシー → 位置情報 → Safari の Web サイト）'
            : err.code === 2
              ? 'GPS の位置がとれません'
              : 'GPS の応答がありません';
        this.onError(msg, err.code);
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 },
    );
  }
  stop() {
    if (this.id != null) navigator.geolocation.clearWatch(this.id);
    this.id = null;
  }
}

// ---- 画面を消さない（Wake Lock） ----
// onState('on' | 'off' | 'unsupported' | 'error')
export class ScreenLock {
  constructor(onState) {
    this.onState = onState;
    this.want = false;
    this.lock = null;
    document.addEventListener('visibilitychange', () => {
      // アプリに戻ってきたら取り直す（裏に回ると自動で外れるため）
      if (document.visibilityState === 'visible' && this.want && !this.lock) this._get();
    });
  }
  get supported() {
    return 'wakeLock' in navigator;
  }
  async on() {
    this.want = true;
    await this._get();
  }
  async off() {
    this.want = false;
    try {
      if (this.lock) await this.lock.release();
    } catch (_) {
      /* すでに外れている */
    }
    this.lock = null;
    this.onState('off');
  }
  async _get() {
    if (!this.supported) {
      this.onState('unsupported');
      return;
    }
    try {
      this.lock = await navigator.wakeLock.request('screen');
      this.onState('on');
      this.lock.addEventListener('release', () => {
        this.lock = null;
        if (this.want) this.onState('error');
      });
    } catch (_) {
      this.lock = null;
      this.onState('error');
    }
  }
}
