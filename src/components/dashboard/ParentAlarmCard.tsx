"use client";

import { BellOff, BellRing, Info, TriangleAlert } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useI18n } from "@/i18n/I18nProvider";
import { hasCriticalProblem } from "@/lib/wake-watchdog";
import { useParentAlarm } from "./useParentAlarm";

/**
 * Tryb alarmu na telefonie rodzica: przełącznik na pulpicie i pełnoekranowy,
 * głośny alarm z potwierdzeniem jednym dotknięciem.
 *
 * @returns {ReactNode} Karta trybu alarmu z nakładką alarmu
 */
export function ParentAlarmCard(): ReactNode {
  const { t } = useI18n();
  const alarm = useParentAlarm();
  const [showInfo, setShowInfo] = useState(false);

  const listener = alarm.status?.listener ?? null;
  const listenerLine = !listener
    ? t("parentAlarm.listenerNone")
    : listener.stale || hasCriticalProblem(listener.problems)
      ? t("parentAlarm.listenerProblem")
      : t("parentAlarm.listenerOk");
  const listenerBad = !listener || listener.stale || hasCriticalProblem(listener.problems);

  return (
    <>
      <section className="rounded-2xl border border-[#263348] bg-[#151B28] p-3 flex flex-col gap-2">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => (alarm.armed ? alarm.disarm() : void alarm.arm())}
            aria-pressed={alarm.armed}
            className="flex-1 min-h-[48px] rounded-xl bg-[#1E2738] hover:bg-[#253248] border border-amber-500/30 text-amber-200 text-sm font-semibold flex items-center justify-center gap-2 active:scale-98 transition-all"
          >
            {alarm.armed ? (
              <BellOff className="w-5 h-5 text-amber-400" />
            ) : (
              <BellRing className="w-5 h-5 text-amber-400" />
            )}
            {alarm.armed ? t("parentAlarm.disarm") : t("parentAlarm.arm")}
          </button>
          <button
            type="button"
            onClick={() => setShowInfo((v) => !v)}
            aria-expanded={showInfo}
            aria-label={t("parentAlarm.title")}
            className="min-w-[48px] min-h-[48px] rounded-xl bg-[#1E2738] border border-[#263348] text-slate-400 flex items-center justify-center"
          >
            <Info className="w-5 h-5" />
          </button>
        </div>
        {showInfo && <p className="text-xs text-slate-400">{t("parentAlarm.info")}</p>}
        {alarm.armed && (
          <>
            <p className="text-xs text-slate-400">{t("parentAlarm.armedHint")}</p>
            <p
              role="status"
              className={`text-xs flex items-center gap-1.5 ${
                listenerBad ? "text-amber-300" : "text-emerald-300/80"
              }`}
            >
              {listenerBad && <TriangleAlert className="w-4 h-4 shrink-0" aria-hidden="true" />}
              {listenerLine}
            </p>
            {alarm.audioBlocked && (
              <p role="alert" className="text-xs text-amber-300">
                {t("parentAlarm.audioBlocked")}
              </p>
            )}
            {alarm.offline && (
              <p role="alert" className="text-xs text-red-300">
                {t("parentAlarm.offline")}
              </p>
            )}
          </>
        )}
      </section>

      {alarm.armed && alarm.activeAlarm && (
        <div
          className="fixed inset-0 z-[60] bg-[#2a0b0b] flex flex-col justify-end items-center px-4 pb-6"
          role="alertdialog"
          aria-modal="true"
          aria-label={t("parentAlarm.title")}
        >
          <div className="w-full max-w-md flex flex-col gap-3">
            <p className="text-center text-3xl font-bold text-amber-300" role="alert">
              {alarm.activeAlarm.kind === "wake"
                ? t("parentAlarm.wake")
                : t("parentAlarm.listenerDown")}
            </p>
            {alarm.activeAlarm.kind === "listener_down" && (
              <p className="text-center text-sm text-amber-100/80 mb-4">
                {t("parentAlarm.listenerDownHint")}
              </p>
            )}
            <button
              type="button"
              onClick={() => void alarm.ack()}
              className="w-full min-h-[72px] rounded-2xl bg-gradient-to-r from-amber-600 to-amber-500 text-slate-950 font-bold text-lg active:scale-98 transition-all"
            >
              {t("parentAlarm.ack")}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
