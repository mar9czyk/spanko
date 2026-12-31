import { describe, expect, it } from "vitest";
import {
  ackAlarm,
  alarmNeedsPushRepeat,
  countParentsOnline,
  evaluateWatchdog,
  getStatus,
  type HeartbeatReport,
  type MonitorStore,
  raiseWakeAlarm,
  recordHeartbeat,
  touchParent,
} from "../wakeMonitor";

const HH = "hh1";
const base: HeartbeatReport = {
  deviceId: "device-1234",
  childId: "c1",
  active: true,
  problems: [],
  batteryLevel: 0.8,
  charging: true,
};

describe("wakeMonitor watchdog", () => {
  it("nie alarmuje, dopóki sygnały „żyję” napływają", () => {
    const store: MonitorStore = new Map();
    recordHeartbeat(store, HH, base, 0);
    recordHeartbeat(store, HH, base, 15_000);
    expect(evaluateWatchdog(store, HH, 40_000)).toBeNull();
  });

  it("zakłada alarm awarii po braku sygnału i robi to tylko raz", () => {
    const store: MonitorStore = new Map();
    recordHeartbeat(store, HH, base, 0);
    const alarm = evaluateWatchdog(store, HH, 50_000);
    expect(alarm?.kind).toBe("listener_down");
    expect(evaluateWatchdog(store, HH, 80_000)).toBeNull();
  });

  it("celowe zakończenie nasłuchu nie jest awarią", () => {
    const store: MonitorStore = new Map();
    recordHeartbeat(store, HH, base, 0);
    recordHeartbeat(store, HH, { ...base, active: false }, 5_000);
    expect(evaluateWatchdog(store, HH, 120_000)).toBeNull();
  });

  it("krytyczny problem alarmuje dopiero po okresie karencji", () => {
    const store: MonitorStore = new Map();
    const bad = { ...base, problems: ["mic_ended" as const] };
    recordHeartbeat(store, HH, bad, 0);
    expect(evaluateWatchdog(store, HH, 10_000)).toBeNull();
    recordHeartbeat(store, HH, bad, 15_000);
    expect(evaluateWatchdog(store, HH, 21_000)?.kind).toBe("listener_down");
  });

  it("ostrzeżenia (np. słaba bateria) nie wywołują alarmu", () => {
    const store: MonitorStore = new Map();
    recordHeartbeat(store, HH, { ...base, problems: ["battery_low", "hidden"] }, 0);
    expect(evaluateWatchdog(store, HH, 30_000)).toBeNull();
  });

  it("po powrocie do zdrowia gasi alarm awarii i pozwala na kolejną awarię", () => {
    const store: MonitorStore = new Map();
    recordHeartbeat(store, HH, base, 0);
    evaluateWatchdog(store, HH, 50_000);
    recordHeartbeat(store, HH, base, 60_000);
    expect(getStatus(store, HH, 60_000).alarm?.ackedAtMs).toBe(60_000);
    expect(evaluateWatchdog(store, HH, 200_000)?.kind).toBe("listener_down");
  });
});

describe("wakeMonitor alarm", () => {
  it("używa ponownie nieodebranego alarmu i tworzy nowy po potwierdzeniu", () => {
    const store: MonitorStore = new Map();
    const first = raiseWakeAlarm(store, HH, "c1", 0);
    expect(first.isNew).toBe(true);
    expect(raiseWakeAlarm(store, HH, "c1", 10_000).isNew).toBe(false);
    expect(ackAlarm(store, HH, first.alarm.id, 11_000)).toBe(true);
    expect(raiseWakeAlarm(store, HH, "c1", 12_000).isNew).toBe(true);
  });

  it("potwierdzony alarm znika ze statusu po minucie", () => {
    const store: MonitorStore = new Map();
    const { alarm } = raiseWakeAlarm(store, HH, "c1", 0);
    ackAlarm(store, HH, alarm.id, 1_000);
    expect(getStatus(store, HH, 30_000).alarm?.ackedAtMs).toBe(1_000);
    expect(getStatus(store, HH, 90_000).alarm).toBeNull();
  });

  it("odrzuca potwierdzenie nieznanego alarmu", () => {
    const store: MonitorStore = new Map();
    raiseWakeAlarm(store, HH, "c1", 0);
    expect(ackAlarm(store, HH, "inny", 1_000)).toBe(false);
  });

  it("powtarza push co minutę, dopóki alarm nie zostanie potwierdzony", () => {
    const alarm = {
      id: "a",
      kind: "wake" as const,
      childId: "c1",
      raisedAtMs: 0,
      ackedAtMs: null,
      lastPushAtMs: 0,
      pushCount: 1,
    };
    expect(alarmNeedsPushRepeat(alarm, 30_000)).toBe(false);
    expect(alarmNeedsPushRepeat(alarm, 60_000)).toBe(true);
    expect(alarmNeedsPushRepeat({ ...alarm, ackedAtMs: 10 }, 60_000)).toBe(false);
    expect(alarmNeedsPushRepeat({ ...alarm, pushCount: 8 }, 120_000)).toBe(false);
  });

  it("liczy telefony rodzica obecne w ostatnich 20 s", () => {
    const store: MonitorStore = new Map();
    touchParent(store, HH, "parent-aaaa", 0);
    touchParent(store, HH, "parent-bbbb", 18_000);
    expect(countParentsOnline(store, HH, 25_000)).toBe(1);
    expect(countParentsOnline(store, HH, 25_000, "parent-bbbb")).toBe(0);
  });
});
