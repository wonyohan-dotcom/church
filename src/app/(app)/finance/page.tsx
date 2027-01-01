import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { requireFinance, canManageFinance } from "@/lib/auth";
import { getBalanceBefore, getCurrentBalance, getYearAdjustment, getYearSummary, monthRange } from "@/lib/finance";
import { findDoubleCounted } from "@/lib/bank";
import { latestBalances } from "@/lib/bank-balance";
import { won, ymd, ymdDash } from "@/lib/format";
import { AmountInput, ConfirmSubmitButton, SubmitButton } from "@/components/form";
import { deleteAdjustment, reconcileBalance } from "./actions";
import { deleteDoubleCounted } from "./bank/actions";
import { Alert, Card, CardTitle, PageHeader, StatCard } from "@/components/ui";
import { YearSelect } from "@/components/year-select";
import { BreakdownBars, MonthlyIncomeExpenseChart } from "@/components/charts";
import { IconPlus, IconSearch, IconTrend } from "@/components/icons";

export const metadata = { title: "회계 관리" };

export default async function FinancePage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string; ok?: string; error?: string; n?: string }>;
}) {
  const staff = await requireFinance();
  const sp = await searchParams;

  const now = new Date();
  const year = Number(sp.year) || now.getFullYear();
  const isThisYear = year === now.getFullYear();
  const month = now.getMonth() + 1;

  const summary = await getYearSummary(staff.churchId, year);

  const thisMonth = isThisYear ? monthRange(year, month) : monthRange(year, 12);
  const [monthIncome, monthExpense, recentOfferings, recentExpenses] = await Promise.all([
    prisma.offering.aggregate({
      where: { churchId: staff.churchId, date: thisMonth },
      _sum: { amount: true },
    }),
    prisma.expense.aggregate({
      where: { churchId: staff.churchId, date: thisMonth },
      _sum: { amount: true },
    }),
    prisma.offering.findMany({
      where: {
        churchId: staff.churchId,
        date: { gte: new Date(year, 0, 1), lt: new Date(year + 1, 0, 1) },
      },
      include: { account: true, member: true },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
      take: 6,
    }),
    prisma.expense.findMany({
      where: {
        churchId: staff.churchId,
        date: { gte: new Date(year, 0, 1), lt: new Date(year + 1, 0, 1) },
      },
      include: { account: true },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
      take: 6,
    }),
  ]);

  // 장부 전체 잔액과, 은행 문자에 찍힌 통장 잔액(통장마다 가장 최근 문자)
  const [current, carried, yearAdjusted, adjustments, bankAlerts, waiting, doubled] = await Promise.all([
    getCurrentBalance(staff.churchId),
    getBalanceBefore(staff.churchId, new Date(year, 0, 1)),
    getYearAdjustment(staff.churchId, year),
    prisma.balanceAdjustment.findMany({
      where: { churchId: staff.churchId },
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
      take: 20,
    }),
    // 잘 쓰지 않는 통장의 마지막 문자도 놓치지 않도록 넉넉히 본다.
    prisma.bankAlert.findMany({
      where: { churchId: staff.churchId, balance: { not: null }, source: { not: "BALANCE" } },
      orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
      take: 500,
      select: {
        id: true,
        direction: true,
        amount: true,
        balance: true,
        bankName: true,
        rawText: true,
        occurredAt: true,
        createdAt: true,
      },
    }),
    // 아직 장부에 넣지 않은 알림 (읽지 못한 문자 포함)
    prisma.bankAlert.groupBy({
      by: ["status"],
      where: { churchId: staff.churchId, status: { in: ["PENDING", "UNREAD"] } },
      _count: { _all: true },
    }),
    findDoubleCounted(staff.churchId),
  ]);
  const bankAccounts = latestBalances(bankAlerts).map((b) => {
    const d = b.when;
    return {
      label: b.tag ? `${b.bank}(${b.tag})` : b.bank,
      when: `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`,
      balance: b.balance,
    };
  });
  const bankTotal = bankAccounts.length ? bankAccounts.reduce((s, b) => s + b.balance, 0) : null;

  // 두 번 적힌 기록을 지우면 장부가 얼마가 되는지
  const doubledEffect = doubled.reduce(
    (s, { alert }) => s + (alert.expense?.amount ?? 0) - (alert.offering?.amount ?? 0),
    0,
  );

  const pendingCount = waiting.find((w) => w.status === "PENDING")?._count._all ?? 0;
  const unreadCount = waiting.find((w) => w.status === "UNREAD")?._count._all ?? 0;
  const bankPending = canManageFinance(staff.role) ? pendingCount + unreadCount : 0;

  const balance = summary.totalIncome - summary.totalExpense;
  const monthLabel = isThisYear ? `${month}월` : "12월";
  const canEdit = canManageFinance(staff.role);

  const years = Array.from({ length: 6 }, (_, i) => now.getFullYear() - i);

  return (
    <>
      <PageHeader
        title="회계 관리"
        description={`${year}년 헌금과 지출을 한눈에 확인합니다.`}
        actions={
          <>
            <YearSelect year={year} years={years} basePath="/finance" />
            {canEdit && (
              <>
                <Link href="/finance/bank" className="btn btn-ghost">
                  입출금 알림함
                  {bankPending > 0 && (
                    <span className="tnum rounded-full bg-primary px-1.5 text-xs font-bold text-primary-ink">
                      {bankPending}
                    </span>
                  )}
                </Link>
                <Link href={`/finance/givers?year=${year}`} className="btn btn-ghost">
                  헌금자별 결산
                </Link>
                <Link href="/finance/offerings/link" className="btn btn-ghost">
                  헌금자 이름 연결
                </Link>
                <Link href="/finance/import" className="btn btn-ghost">
                  엑셀 가져오기
                </Link>
                <Link href="/finance/expenses/new" className="btn btn-ghost">
                  지출 입력
                </Link>
                <Link href="/finance/offerings/new" className="btn btn-primary">
                  <IconPlus width={16} height={16} />
                  헌금 입력
                </Link>
              </>
            )}
          </>
        }
      />

      {/* 수입·지출 내역 찾기 — 가장 자주 쓰는 기능이라 맨 위에 둔다 */}
      <form action="/finance/ledger" method="get" className="card mb-5 flex items-center gap-2 p-2 pl-3">
        <IconSearch width={18} height={18} className="shrink-0 text-ink-3" />
        <input type="hidden" name="year" value={year} />
        <input
          name="q"
          type="search"
          placeholder="수입·지출 찾기 (이름, 거래처, 적요, 금액)"
          className="min-w-0 flex-1 bg-transparent py-2 text-[16px] text-ink outline-none placeholder:text-ink-3"
          enterKeyHint="search"
        />
        <Link href={`/finance/ledger?year=${year}`} className="btn btn-ghost btn-sm shrink-0">
          전체 내역
        </Link>
      </form>

      {bankPending > 0 && (
        <Link
          href="/finance/bank"
          className="mb-5 flex items-center justify-between gap-3 rounded-xl bg-primary-soft px-4 py-3 text-sm font-semibold text-primary-soft-ink"
        >
          <span>은행 입출금 알림 {bankPending}건이 기록을 기다리고 있습니다.</span>
          <span aria-hidden>→</span>
        </Link>
      )}

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label={`${monthLabel} 수입`}
          value={won(monthIncome._sum.amount ?? 0)}
          tone="income"
        />
        <StatCard
          label={`${monthLabel} 지출`}
          value={won(monthExpense._sum.amount ?? 0)}
          tone="expense"
        />
        <StatCard label={`${year}년 총수입`} value={won(summary.totalIncome)} icon={<IconTrend />} />
        <StatCard
          label="현재 잔액"
          value={won(current.balance)}
          sub={`${year}년 수입−지출 ${won(balance)}`}
          tone={current.balance >= 0 ? "primary" : "expense"}
        />
      </div>

      {/* 지금 통장에 있어야 할 돈 — 해마다 넘어온 돈까지 모두 더한 잔액. 은행 문자의 잔액과 맞춰 본다. */}
      <Card className="mb-5">
        <div id="reconcile" className="scroll-mt-24" />
        {sp.ok === "adjusted" && (
          <div className="mb-4">
            <Alert tone="income">장부 잔액을 통장 잔액에 맞췄습니다. 차이는 아래 &apos;잔액 조정&apos;에 기록했습니다.</Alert>
          </div>
        )}
        {sp.ok === "same" && (
          <div className="mb-4">
            <Alert tone="income">입력한 통장 잔액이 장부와 이미 같습니다.</Alert>
          </div>
        )}
        {sp.ok === "adjust-deleted" && (
          <div className="mb-4">
            <Alert tone="income">잔액 조정을 지웠습니다.</Alert>
          </div>
        )}
        {sp.ok === "double" && (
          <div className="mb-4">
            <Alert tone={Number(sp.n) > 0 ? "income" : "warn"}>
              {Number(sp.n) > 0 ? `두 번 적힌 기록 ${Number(sp.n)}건을 지웠습니다.` : "지운 기록이 없습니다."}
            </Alert>
          </div>
        )}
        {sp.error === "balance" && (
          <div className="mb-4">
            <Alert tone="warn">통장 잔액을 숫자로 입력해 주세요.</Alert>
          </div>
        )}

        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="eyebrow">잔액 맞춰 보기</p>
            <p className="tnum mt-1.5 text-[1.9rem] font-bold leading-none tracking-[-0.03em] text-ink">
              {won(current.balance)}
            </p>
            <p className="tnum mt-1.5 text-xs leading-relaxed text-ink-3">
              {carried !== 0 || yearAdjusted !== 0 ? (
                <>
                  {year}년 이전에서 넘어온 돈 {won(carried)} + {year}년 수입 {won(summary.totalIncome)} − {year}년 지출{" "}
                  {won(summary.totalExpense)}
                  {yearAdjusted !== 0 && ` ${yearAdjusted > 0 ? "+" : "−"} 잔액 조정 ${won(Math.abs(yearAdjusted))}`}
                  {current.balance !== carried + balance + yearAdjusted && " + 그 뒤 기록"}
                </>
              ) : (
                <>처음 기록부터 지금까지 모든 수입에서 지출을 뺀 돈</>
              )}
            </p>
          </div>
          <Link href="/finance/ledger" className="text-sm font-semibold text-primary">
            내역 보기 →
          </Link>
        </div>

        {bankTotal !== null && (
          <div
            className={`mt-4 rounded-xl px-4 py-3 text-sm ${bankTotal === current.balance ? "bg-income-soft text-income" : "bg-warn-soft text-warn"}`}
          >
            <p className="font-semibold">
              통장 잔액 {won(bankTotal)}{" "}
              {bankTotal === current.balance
                ? "— 장부와 똑같습니다 ✓"
                : `— 장부가 ${won(Math.abs(bankTotal - current.balance))} ${bankTotal > current.balance ? "적습니다" : "많습니다"}`}
            </p>
            <p className="mt-0.5 text-xs opacity-80">
              {bankAccounts.map((b) => `${b.label} ${won(b.balance)} · ${b.when} 문자 기준`).join(" / ")}
            </p>
          </div>
        )}

        {canEdit && doubled.length > 0 && (
          <form action={deleteDoubleCounted} className="mt-4 rounded-xl border border-warn px-4 py-3">
            <p className="text-sm font-semibold text-ink">두 번 적힌 것으로 보이는 기록 {doubled.length}건</p>
            <p className="tnum mt-1 text-xs leading-relaxed text-ink-3">
              &apos;문자 없이 오간 돈&apos;으로 적었는데, 그 거래의 은행 문자가 따로 와서 이미 적혀 있습니다.
              {doubledEffect !== 0 && ` 모두 지우면 장부가 ${won(current.balance + doubledEffect)}이 됩니다.`}
            </p>
            <ul className="mt-2 max-h-80 divide-y divide-line overflow-y-auto text-sm">
              {doubled.map(({ alert: a, between }) => (
                <li key={a.id}>
                  <label className="flex items-center gap-3 py-2">
                    <input type="checkbox" name="id" value={a.id} defaultChecked className="shrink-0" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-ink-2">
                        {ymd(a.occurredAt)} ·{" "}
                        {a.offering
                          ? `${a.offering.account.name}${a.offering.member ? ` · ${a.offering.member.name}` : ""}`
                          : (a.expense?.account.name ?? "아직 기록 전")}
                      </span>
                      <span className="tnum block text-xs text-ink-3">
                        {`이미 적힌 문자: ${between
                          .slice(0, 3)
                          .map((b) => `${b.counterparty ?? "이름 없음"} ${b.direction === "IN" ? "+" : "−"}${won(b.amount)}`)
                          .join(", ")}${between.length > 3 ? ` 외 ${between.length - 3}건` : ""}`}
                      </span>
                    </span>
                    <span
                      className={`tnum shrink-0 font-semibold ${a.direction === "IN" ? "text-income" : "text-expense"}`}
                    >
                      {a.direction === "IN" ? "+" : "−"}
                      {won(a.amount)}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <ConfirmSubmitButton
              message="고른 기록을 장부에서 지울까요? 은행 문자로 적힌 원래 기록은 그대로 남습니다."
              className="btn btn-primary btn-sm mt-2 w-full"
            >
              고른 기록 지우기
            </ConfirmSubmitButton>
          </form>
        )}

        {canEdit && bankTotal !== current.balance && (
          <div className="mt-4 space-y-3 border-t border-line pt-4">
            {bankPending > 0 && (
              <Link
                href="/finance/bank"
                className="flex items-center justify-between gap-3 rounded-xl bg-primary-soft px-4 py-3 text-sm text-primary-soft-ink"
              >
                <span>
                  <span className="font-semibold">먼저 입출금 알림함을 정리해 주세요.</span>
                  <span className="mt-0.5 block text-xs opacity-80">
                    장부에 아직 넣지 않은 알림 {pendingCount}건
                    {unreadCount > 0 && `, 읽지 못한 문자 ${unreadCount}건`}이 있습니다. 이것을 기록하면 차이가 줄어듭니다.
                  </span>
                </span>
                <span aria-hidden>→</span>
              </Link>
            )}

            <details className="rounded-xl bg-surface-2 px-4 py-3" open={bankPending === 0 && doubled.length === 0}>
              <summary className="cursor-pointer text-sm font-semibold text-ink">통장 잔액에 맞추기</summary>
              <p className="mt-2 text-xs leading-relaxed text-ink-3">
                앱을 쓰기 전부터 통장에 있던 돈, 문자 없이 붙은 이자·수수료처럼 헌금·지출로 적기 어려운 차이를
                &apos;잔액 조정&apos; 한 건으로 적어 장부를 통장에 맞춥니다. 헌금·지출 결산에는 들어가지 않습니다. 아래 금액은 마지막 은행 문자의 잔액이니, 은행 앱에서 보이는 금액과
                다르면 고쳐 적어 주세요.
                {bankPending > 0 && (
                  <strong className="mt-1 block text-warn">
                    알림함을 정리하지 않고 맞추면, 나중에 그 알림을 기록할 때 그만큼 다시 어긋납니다.
                  </strong>
                )}
              </p>
              <form action={reconcileBalance} className="mt-3 grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
                <label className="block text-sm">
                  <span className="mb-1 block font-semibold text-ink-2">지금 통장에 있는 돈 (모든 통장 합계)</span>
                  <AmountInput name="bankBalance" defaultValue={bankTotal} required />
                </label>
                <label className="block min-w-0 text-sm">
                  <span className="mb-1 block font-semibold text-ink-2">기준 날짜</span>
                  <input type="date" name="date" defaultValue={ymdDash(now)} className="field" />
                </label>
                <SubmitButton pendingLabel="맞추는 중…">장부를 이 금액에 맞추기</SubmitButton>
              </form>
            </details>
          </div>
        )}

        {adjustments.length > 0 && (
          <div className="mt-4 border-t border-line pt-4">
            <p className="mb-2 text-xs font-semibold text-ink-3">잔액 조정 기록</p>
            <ul className="divide-y divide-line text-sm">
              {adjustments.map((a) => (
                <li key={a.id} className="flex items-center gap-3 py-2">
                  <span className="tnum shrink-0 text-xs text-ink-3">{ymd(a.date)}</span>
                  <span className="min-w-0 flex-1 truncate text-ink-2">{a.note ?? "잔액 조정"}</span>
                  <span className={`tnum shrink-0 font-semibold ${a.amount >= 0 ? "text-income" : "text-expense"}`}>
                    {a.amount >= 0 ? "+" : "−"}
                    {won(Math.abs(a.amount))}
                  </span>
                  {canEdit && (
                    <form action={deleteAdjustment}>
                      <input type="hidden" name="id" value={a.id} />
                      <ConfirmSubmitButton
                        message="이 잔액 조정을 지울까요? 장부 잔액이 그만큼 다시 바뀝니다."
                        className="btn btn-quiet btn-sm"
                      >
                        지우기
                      </ConfirmSubmitButton>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>

      <div className="mb-5">
        <Card>
          <CardTitle>월별 수입 · 지출</CardTitle>
          <MonthlyIncomeExpenseChart data={summary.monthly} />
        </Card>
      </div>

      <div className="mb-5 grid gap-5 lg:grid-cols-2">
        <Card>
          <CardTitle
            action={
              <Link
                href={`/finance/report?year=${year}`}
                className="text-sm font-semibold text-primary hover:underline"
              >
                결산서
              </Link>
            }
          >
            헌금 종류별 ({year}년)
          </CardTitle>
          <BreakdownBars
            items={summary.incomeByAccount}
            emptyText="아직 입력된 헌금이 없습니다."
          />
        </Card>

        <Card>
          <CardTitle>지출 항목별 ({year}년)</CardTitle>
          <BreakdownBars
            items={summary.expenseByAccount}
            emptyText="아직 입력된 지출이 없습니다."
          />
        </Card>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card padded={false}>
          <div className="p-5 pb-3">
            <CardTitle
              action={
                <Link
                  href="/finance/offerings"
                  className="text-sm font-semibold text-primary hover:underline"
                >
                  전체 보기
                </Link>
              }
            >
              최근 헌금
            </CardTitle>
          </div>
          {recentOfferings.length === 0 ? (
            <p className="px-5 pb-6 text-center text-sm text-ink-3">기록이 없습니다.</p>
          ) : (
            <ul className="divide-y divide-line">
              {recentOfferings.map((o) => (
                <li key={o.id} className="flex items-center gap-3 px-5 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-ink">
                      {o.account.name}
                    </span>
                    <span className="tnum block truncate text-xs text-ink-3">
                      {ymd(o.date)}
                      {(o.member?.name || o.donorName) &&
                        ` · ${o.member?.name ?? o.donorName}`}
                    </span>
                  </span>
                  <span className="tnum shrink-0 text-sm font-semibold text-income">
                    {won(o.amount)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card padded={false}>
          <div className="p-5 pb-3">
            <CardTitle
              action={
                <Link
                  href="/finance/expenses"
                  className="text-sm font-semibold text-primary hover:underline"
                >
                  전체 보기
                </Link>
              }
            >
              최근 지출
            </CardTitle>
          </div>
          {recentExpenses.length === 0 ? (
            <p className="px-5 pb-6 text-center text-sm text-ink-3">기록이 없습니다.</p>
          ) : (
            <ul className="divide-y divide-line">
              {recentExpenses.map((e) => (
                <li key={e.id} className="flex items-center gap-3 px-5 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-ink">
                      {e.account.name}
                    </span>
                    <span className="tnum block truncate text-xs text-ink-3">
                      {ymd(e.date)}
                      {e.payee && ` · ${e.payee}`}
                    </span>
                  </span>
                  <span className="tnum shrink-0 text-sm font-semibold text-expense">
                    {won(e.amount)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="mt-5 flex justify-center">
        <Link href="/finance/accounts" className="btn btn-quiet btn-sm">
          계정과목 관리
        </Link>
      </div>
    </>
  );
}
