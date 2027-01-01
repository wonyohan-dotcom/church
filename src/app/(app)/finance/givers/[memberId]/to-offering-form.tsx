"use client";

import { useState } from "react";
import { SubmitButton } from "@/components/form";
import { won } from "@/lib/format";

type Row = { id: string; amount: number; label: string; sub: string };

/** 영수증에서 빠진 입금(내부이체 등) 가운데 실제로는 헌금인 것을 골라 한 번에 헌금 항목으로 바꾼다. */
export function ToOfferingForm({
  rows,
  accounts,
  action,
}: {
  rows: Row[];
  accounts: Array<{ id: string; name: string }>;
  action: (formData: FormData) => Promise<void>;
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const all = picked.size === rows.length;
  const sum = rows.filter((r) => picked.has(r.id)).reduce((s, r) => s + r.amount, 0);

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <form action={action}>
      <div className="flex justify-end px-5 pb-1">
        <button
          type="button"
          className="text-sm font-semibold text-primary"
          onClick={() => setPicked(all ? new Set() : new Set(rows.map((r) => r.id)))}
        >
          {all ? "모두 풀기" : "모두 고르기"}
        </button>
      </div>
      <ul className="divide-y divide-line">
        {rows.map((r) => (
          <li key={r.id}>
            <label className="flex items-center gap-3 px-5 py-3">
              <input
                type="checkbox"
                name="id"
                value={r.id}
                checked={picked.has(r.id)}
                onChange={() => toggle(r.id)}
                className="h-5 w-5 shrink-0"
              />
              <span className="min-w-0 flex-1">
                <span className="tnum block text-sm font-semibold text-ink">{r.label}</span>
                {r.sub && <span className="block truncate text-xs text-ink-3">{r.sub}</span>}
              </span>
              <span className="tnum shrink-0 text-sm font-bold text-ink">{won(r.amount)}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="space-y-3 border-t border-line p-5">
        <div className="grid grid-cols-2 gap-3">
          <label className="block min-w-0 text-sm">
            <span className="mb-1 block font-semibold text-ink-2">헌금 항목</span>
            <select name="accountId" className="field" required defaultValue="">
              <option value="">고르기</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block min-w-0 text-sm">
            <span className="mb-1 block font-semibold text-ink-2">낸 방법</span>
            <select name="method" className="field" defaultValue="CASH">
              <option value="CASH">현금 (대신 입금함)</option>
              <option value="TRANSFER">본인이 계좌이체</option>
            </select>
          </label>
        </div>
        {picked.size > 0 ? (
          <SubmitButton className="btn btn-primary w-full" pendingLabel="바꾸는 중…">
            {`${picked.size}건 ${won(sum)}을 헌금으로 바꾸기`}
          </SubmitButton>
        ) : (
          <p className="text-center text-sm text-ink-3">헌금인 것을 골라 주세요.</p>
        )}
      </div>
    </form>
  );
}
