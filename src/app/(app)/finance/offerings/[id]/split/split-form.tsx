"use client";

import { useState } from "react";
import { MemberPicker, type PickableMember } from "@/components/member-picker";
import { SubmitButton } from "@/components/form";

type Row = { key: number; member: PickableMember | null; amount: number };

const fmt = (n: number) => n.toLocaleString("ko-KR");

/** 헌금 한 건을 사람별 금액으로 나누는 입력 칸. 나눈 합이 원래 금액과 같아야 저장된다. */
export function SplitForm({
  action,
  total,
  members,
  initial,
}: {
  action: (formData: FormData) => void | Promise<void>;
  total: number;
  members: PickableMember[];
  initial: { member: PickableMember | null; amount: number }[];
}) {
  const [rows, setRows] = useState<Row[]>(() => initial.map((r, i) => ({ key: i, ...r })));
  const [nextKey, setNextKey] = useState(initial.length);

  const sum = rows.reduce((s, r) => s + r.amount, 0);
  const left = total - sum;
  const filled = rows.filter((r) => r.amount > 0).length;

  const setAmount = (key: number, amount: number) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, amount } : r)));

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="count" value={rows.length} />
      {rows.map((r, i) => (
        <div key={r.key} className="card space-y-3 p-4">
          <div className="flex items-center justify-between">
            <p className="text-sm font-bold text-ink">{i + 1}번째 몫</p>
            {rows.length > 2 && (
              <button
                type="button"
                className="btn btn-quiet btn-sm"
                onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
              >
                빼기
              </button>
            )}
          </div>
          <MemberPicker
            members={members}
            name={`memberId_${i}`}
            defaultMember={r.member}
            label="누구 몫인가요"
            hint="비워 두면 무명으로 남습니다."
          />
          <div>
            <span className="label">금액</span>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  name={`amount_${i}`}
                  value={r.amount ? fmt(r.amount) : ""}
                  placeholder="0"
                  onChange={(e) => setAmount(r.key, Number(e.target.value.replace(/[^\d]/g, "")) || 0)}
                  className="field tnum pr-9 text-right text-[1.05rem] font-semibold"
                />
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-ink-3">
                  원
                </span>
              </div>
              {left !== 0 && r.amount + left > 0 && (
                <button type="button" className="btn btn-ghost shrink-0" onClick={() => setAmount(r.key, r.amount + left)}>
                  남은 돈 넣기
                </button>
              )}
            </div>
          </div>
        </div>
      ))}

      <button
        type="button"
        className="btn btn-ghost w-full"
        disabled={rows.length >= 20}
        onClick={() => {
          setRows((rs) => [...rs, { key: nextKey, member: null, amount: Math.max(0, left) }]);
          setNextKey((k) => k + 1);
        }}
      >
        + 한 사람 더
      </button>

      <div
        className={`sticky bottom-24 z-10 flex items-center justify-between gap-3 rounded-xl px-4 py-3 text-sm shadow-[var(--shadow-sm)] lg:bottom-4 ${
          left === 0 ? "bg-income-soft text-income" : "bg-warn-soft text-warn"
        }`}
      >
        <span className="tnum font-semibold">
          {left === 0
            ? `나눈 합계 ${fmt(sum)}원 — 원래 금액과 같습니다 ✓`
            : left > 0
              ? `아직 ${fmt(left)}원이 남았습니다`
              : `${fmt(-left)}원이 넘칩니다`}
        </span>
        {left === 0 && filled >= 2 ? (
          <SubmitButton pendingLabel="나누는 중…">이대로 나누기</SubmitButton>
        ) : (
          <button type="button" className="btn btn-primary" disabled>
            이대로 나누기
          </button>
        )}
      </div>
    </form>
  );
}
