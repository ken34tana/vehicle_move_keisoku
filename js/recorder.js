// 記録：加速度センサー 1 回ごとに 1 行。約 1 秒ごとにまとめて IndexedDB へ保存する
import { addRecord, putRecord, addChunk } from './db.js';
import { PeakHold } from './calc.js';

export class Recorder {
  constructor() {
    this.active = false;
  }

  // meta：ゼロ点や設定など、あとで見返すときの情報
  async start(meta) {
    this.startedAt = Date.now();
    this.t0 = performance.now() / 1000;
    this.rows = [];
    this.seq = 0;
    this.count = 0;
    this.gpsCount = 0;
    this.maxSpeed = 0;
    this.peaks = new PeakHold();
    this.lastGps = null;
    this.gpsNew = false;
    this.rec = { startedAt: this.startedAt, endedAt: null, sampleCount: 0, gpsCount: 0, meta };
    this.rec.id = await addRecord(this.rec);
    this.active = true;
    this.saving = Promise.resolve();
    this.timer = setInterval(() => this.flush(), 1000);
    return this.rec.id;
  }

  // GPS の値を受け取る（次の加速度の行に入る）
  gps(fix, speedMs, src) {
    if (!this.active) return;
    this.lastGps = { ...fix, kmh: speedMs == null ? null : speedMs * 3.6, src };
    this.gpsNew = true;
    this.gpsCount++;
    if (speedMs != null && speedMs * 3.6 > this.maxSpeed) this.maxSpeed = speedMs * 3.6;
  }

  // t：センサーの時刻（秒、performance.now と同じ基準）
  sample(t, raw, filt) {
    if (!this.active) return;
    const g = this.lastGps;
    this.rows.push([
      t - this.t0,
      raw.lon,
      raw.lat,
      filt.lon,
      filt.lat,
      g ? g.kmh : null,
      g ? g.src : null,
      g ? g.lat : null,
      g ? g.lon : null,
      g ? g.acc : null,
      g ? g.fixMs : null,
      this.gpsNew ? 1 : 0,
    ]);
    this.gpsNew = false;
    this.count++;
    this.peaks.update(filt.lon, filt.lat);
  }

  get elapsed() {
    return this.active ? performance.now() / 1000 - this.t0 : 0;
  }

  flush() {
    if (!this.rows.length) return this.saving;
    const chunk = { recordId: this.rec.id, seq: this.seq++, rows: this.rows };
    this.rows = [];
    // 順番に保存（前の保存が終わってから次）
    this.saving = this.saving.then(() => addChunk(chunk)).catch((e) => {
      this.error = e;
    });
    return this.saving;
  }

  async stop() {
    if (!this.active) return null;
    this.active = false;
    clearInterval(this.timer);
    await this.flush();
    Object.assign(this.rec, {
      endedAt: Date.now(),
      sampleCount: this.count,
      gpsCount: this.gpsCount,
      peaks: this.peaks.toJSON(),
      maxSpeedKmh: this.maxSpeed,
    });
    await putRecord(this.rec);
    if (this.error) throw this.error;
    return this.rec;
  }
}
