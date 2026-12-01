// 記録：加速度センサー 1 回ごとに 1 行。約 1 秒ごとにまとめて IndexedDB へ保存する
import { addRecord, putRecord, addChunk } from './db.js';
import { PeakHold } from './calc.js';
import { tripSummary, thumbnail, computeLaps, lineDirection } from './track.js';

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
    this.fixes = []; // 走行のまとめ（距離・小さな絵・ラップ）用
    this.line = null;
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
    if (fix.lat != null) {
      this.fixes.push({ t: (fix.fixMs - this.startedAt) / 1000, v: speedMs, lat: fix.lat, lon: fix.lon });
    }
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

  // ラップ用のコントロールライン（記録に残し、あとでラップを計算する）
  setLine(line) {
    this.line = line ? { lat: line.lat, lon: line.lon, dx: line.dx ?? null, dy: line.dy ?? null } : null;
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
    try {
      const s = tripSummary(this.fixes);
      const summary = { distance: s.distance, vmaxKmh: s.vmax * 3.6, vavgKmh: s.vavg * 3.6, thumb: thumbnail(this.fixes) };
      if (this.line) {
        const line = { ...this.line };
        if (line.dx == null) Object.assign(line, lineDirection(line, this.fixes) || {});
        this.rec.line = line;
        const laps = line.dx != null ? computeLaps(this.fixes, line) : [];
        summary.lapCount = laps.length;
        summary.bestLap = laps.length ? Math.min(...laps.map((l) => l.time)) : null;
      }
      this.rec.summary = summary;
    } catch (_) {
      /* まとめが作れなくても記録は残す */
    }
    await putRecord(this.rec);
    if (this.error) throw this.error;
    return this.rec;
  }
}
