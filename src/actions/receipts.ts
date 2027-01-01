"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getSession, requireFinance, requireUser, requireStaff } from "@/lib/auth";
import { getChurch, logAudit } from "@/lib/church";
import { getMemberYearOfferings } from "@/lib/finance";
import { encryptSensitive, normalizeRegNo } from "@/lib/crypto";
import { STAFF_ROLES } from "@/lib/constants";
import { str, won } from "@/lib/format";
import { notifyMember, notifyRoles } from "@/lib/push";
import { getReceiptTargets, savedRegNoEnc } from "@/lib/receipt-targets";

/** 연도별 일련번호. 예: 2026-0001 */
async function nextReceiptNo(churchId: string, year: number): Promise<string> {
  const count = await prisma.donationReceipt.count({ where: { churchId, year } });
  return `${year}-${String(count + 1).padStart(4, "0")}`;
}

/**
 * 해당 교인·연도의 헌금을 다시 집계해 영수증 명세를 채운다.
 * 발급 시점의 장부를 그대로 옮겨 담으므로, 나중에 헌금이 수정되면 재발급이 필요하다.
 */
async function fillReceiptItems(receiptId: string, memberId: string, year: number) {
  const { items, deductibleTotal } = await getMemberYearOfferings(memberId, year);
  const deductible = items.filter((i) => i.deductible);

  await prisma.$transaction([
    prisma.donationReceiptItem.deleteMany({ where: { receiptId } }),
    prisma.donationReceiptItem.createMany({
      data: deductible.map((i) => ({
        receiptId,
        accountName: i.accountName,
        amount: i.amount,
        count: i.count,
      })),
    }),
    prisma.donationReceipt.update({
      where: { id: receiptId },
      data: { totalAmount: deductibleTotal },
    }),
  ]);

  return deductibleTotal;
}

/* ── 성도: 신청 ──────────────────────────── */

export async function requestReceipt(formData: FormData) {
  const user = await requireUser();
  if (!user.memberId) redirect("/my?error=no-member");

  const year = Number(formData.get("year"));
  if (!Number.isInteger(year) || year < 2000 || year > new Date().getFullYear()) {
    redirect("/my/receipts?error=year");
  }

  // 주민등록번호 처리 안내에 동의해야 신청할 수 있다.
  if (formData.get("agree") !== "1") redirect("/my/receipts?error=agree");

  const member = await prisma.member.findUnique({ where: { id: user.memberId } });
  if (!member) redirect("/my?error=no-member");

  // 새로 적은 번호가 없으면 지난 영수증에 적었던 번호를 다시 쓴다.
  const regNoRaw = String(formData.get("regNo") ?? "");
  const regNo = normalizeRegNo(regNoRaw);
  const regNoEnc = regNo
    ? encryptSensitive(regNo)
    : !regNoRaw.trim() && formData.get("useSaved") === "1"
      ? await savedRegNoEnc(member.id)
      : null;
  if (!regNoEnc) redirect("/my/receipts?error=regno");

  // 주소 검색으로 채운 도로명 주소와 직접 적은 상세 주소를 한 줄로 합친다.
  const road = str(formData.get("address"));
  const detail = str(formData.get("addressDetail"));
  const address = [road, detail].filter(Boolean).join(" ");
  if (!address) redirect("/my/receipts?error=address");
  const phone = str(formData.get("phone"));

  // 적은 주소·연락처를 교적에도 반영한다 (관리자 화면의 교인 정보가 함께 바뀐다).
  if (formData.get("saveToMember") === "1") {
    const postal = str(formData.get("postalCode"));
    await prisma.member.update({
      where: { id: member.id },
      data: {
        address: road,
        addressDetail: detail,
        ...(postal ? { postalCode: postal } : {}),
        ...(phone ? { phone } : {}),
      },
    });
  }

  const existing = await prisma.donationReceipt.findUnique({
    where: { memberId_year: { memberId: member.id, year } },
  });
  if (existing && existing.status !== "CANCELED") {
    redirect(`/my/receipts?error=duplicate&year=${year}`);
  }

  const { deductibleTotal } = await getMemberYearOfferings(member.id, year);
  if (deductibleTotal <= 0) {
    redirect(`/my/receipts?error=no-offering&year=${year}`);
  }

  const church = await getChurch(member.churchId);
  const autoIssue = church.receiptAutoIssue;

  const receipt = existing
    ? await prisma.donationReceipt.update({
        where: { id: existing.id },
        data: {
          status: autoIssue ? "ISSUED" : "REQUESTED",
          requestedAt: new Date(),
          issuedAt: autoIssue ? new Date() : null,
          donorName: member.name,
          donorRegNoEnc: regNoEnc,
          donorAddress: address,
          donorPhone: phone ?? member.phone,
          rejectReason: null,
        },
      })
    : await prisma.donationReceipt.create({
        data: {
          churchId: member.churchId,
          receiptNo: await nextReceiptNo(member.churchId, year),
          year,
          memberId: member.id,
          donorName: member.name,
          donorRegNoEnc: regNoEnc,
          donorAddress: address,
          donorPhone: phone ?? member.phone,
          status: autoIssue ? "ISSUED" : "REQUESTED",
          issuedAt: autoIssue ? new Date() : null,
        },
      });

  await fillReceiptItems(receipt.id, member.id, year);

  await logAudit({
    churchId: member.churchId,
    action: autoIssue ? "ISSUE" : "REQUEST",
    entity: "DonationReceipt",
    entityId: receipt.id,
    summary: `${year}년 기부금영수증 ${autoIssue ? "자동발급" : "신청"}: ${member.name}`,
    userId: user.id,
  });

  // 자동발급이면 성도에게, 아니면 처리할 회계 담당자에게 알린다.
  if (autoIssue) {
    await notifyMember(member.id, {
      title: "기부금영수증이 발급되었습니다",
      body: `${year}년 귀속 · ${won(deductibleTotal)}. 눌러서 확인하고 인쇄하세요.`,
      url: `/my/receipts/${receipt.id}`,
      tag: `receipt-${receipt.id}`,
    });
  } else {
    await notifyRoles(member.churchId, ["ADMIN", "FINANCE"], {
      title: "기부금영수증 신청이 들어왔습니다",
      body: `${member.name} 성도 · ${year}년 귀속 ${won(deductibleTotal)}`,
      url: "/receipts",
      tag: "receipt-request",
    });
  }

  revalidatePath("/my/receipts");
  revalidatePath("/receipts");

  // 자동발급이면 곧바로 영수증을 열어 준다.
  redirect(autoIssue ? `/my/receipts/${receipt.id}?ok=issued` : "/my/receipts?ok=requested");
}

/** 성도가 본인 신청을 취소한다. */
export async function cancelReceipt(id: string) {
  const user = await requireUser();

  const receipt = await prisma.donationReceipt.findUnique({ where: { id } });
  if (!receipt || receipt.churchId !== user.churchId) redirect("/my/receipts");

  const isOwner = receipt.memberId === user.memberId;
  const isStaff = STAFF_ROLES.includes(user.role);
  if (!isOwner && !isStaff) redirect("/my/receipts");

  // 이미 발급된 영수증은 성도가 스스로 취소할 수 없다.
  if (receipt.status === "ISSUED" && !isStaff) {
    redirect("/my/receipts?error=already-issued");
  }

  await prisma.donationReceipt.update({
    where: { id },
    data: { status: "CANCELED" },
  });

  await logAudit({
    churchId: receipt.churchId,
    action: "CANCEL",
    entity: "DonationReceipt",
    entityId: id,
    summary: `${receipt.year}년 기부금영수증 취소: ${receipt.donorName}`,
    userId: user.id,
  });

  revalidatePath("/my/receipts");
  revalidatePath("/receipts");
  redirect(isStaff ? "/receipts?ok=canceled" : "/my/receipts?ok=canceled");
}

/* ── 교회: 발급 · 반려 ───────────────────── */

export async function issueReceipt(id: string) {
  const staff = await requireStaff();

  const receipt = await prisma.donationReceipt.findUnique({ where: { id } });
  if (!receipt || receipt.churchId !== staff.churchId) redirect("/receipts");

  // 발급 직전에 장부를 다시 읽어 최신 금액으로 맞춘다.
  const total = await fillReceiptItems(receipt.id, receipt.memberId, receipt.year);

  await prisma.donationReceipt.update({
    where: { id },
    data: {
      status: "ISSUED",
      issuedAt: new Date(),
      issuedById: staff.id,
      rejectReason: null,
    },
  });

  await logAudit({
    churchId: staff.churchId,
    action: "ISSUE",
    entity: "DonationReceipt",
    entityId: id,
    summary: `${receipt.year}년 기부금영수증 발급: ${receipt.donorName} (${total.toLocaleString("ko-KR")}원)`,
    userId: staff.id,
  });

  await notifyMember(receipt.memberId, {
    title: "기부금영수증이 발급되었습니다",
    body: `${receipt.year}년 귀속 · ${won(total)}. 눌러서 확인하고 인쇄하세요.`,
    url: `/my/receipts/${receipt.id}`,
    tag: `receipt-${receipt.id}`,
  });

  revalidatePath("/receipts");
  revalidatePath("/my/receipts");
  redirect(`/receipts/${id}?ok=issued`);
}

export async function rejectReceipt(id: string, formData: FormData) {
  const staff = await requireStaff();

  const reason = str(formData.get("reason"));
  const receipt = await prisma.donationReceipt.findUnique({ where: { id } });
  if (!receipt || receipt.churchId !== staff.churchId) redirect("/receipts");

  await prisma.donationReceipt.update({
    where: { id },
    data: { status: "REJECTED", rejectReason: reason },
  });

  await logAudit({
    churchId: staff.churchId,
    action: "REJECT",
    entity: "DonationReceipt",
    entityId: id,
    summary: `${receipt.year}년 기부금영수증 반려: ${receipt.donorName}`,
    userId: staff.id,
  });

  await notifyMember(receipt.memberId, {
    title: "기부금영수증 신청이 반려되었습니다",
    body: reason ?? "교회 사무실에 문의해 주세요.",
    url: "/my/receipts",
    tag: `receipt-${id}`,
  });

  revalidatePath("/receipts");
  revalidatePath("/my/receipts");
  redirect("/receipts?ok=rejected");
}

/**
 * 교회가 성도를 대신해 영수증을 만들어 발급한다.
 * (온라인 신청이 어려운 어르신 성도를 위해 필요하다)
 */
export async function issueReceiptForMember(formData: FormData) {
  const staff = await requireStaff();

  const memberId = str(formData.get("memberId"));
  const year = Number(formData.get("year"));
  if (!memberId || !Number.isInteger(year)) redirect("/receipts?error=input");

  const member = await prisma.member.findUnique({ where: { id: memberId } });
  if (!member || member.churchId !== staff.churchId) redirect("/receipts?error=input");

  const { deductibleTotal } = await getMemberYearOfferings(memberId, year);
  if (deductibleTotal <= 0) redirect("/receipts?error=no-offering");

  const regNo = normalizeRegNo(String(formData.get("regNo") ?? ""));

  const existing = await prisma.donationReceipt.findUnique({
    where: { memberId_year: { memberId, year } },
  });

  const receipt = existing
    ? await prisma.donationReceipt.update({
        where: { id: existing.id },
        data: {
          status: "ISSUED",
          issuedAt: new Date(),
          issuedById: staff.id,
          donorName: member.name,
          donorAddress: str(formData.get("address")) ?? member.address,
          donorPhone: member.phone,
          ...(regNo ? { donorRegNoEnc: encryptSensitive(regNo) } : {}),
        },
      })
    : await prisma.donationReceipt.create({
        data: {
          churchId: staff.churchId,
          receiptNo: await nextReceiptNo(staff.churchId, year),
          year,
          memberId,
          donorName: member.name,
          donorAddress: str(formData.get("address")) ?? member.address,
          donorPhone: member.phone,
          donorRegNoEnc: regNo ? encryptSensitive(regNo) : null,
          status: "ISSUED",
          issuedAt: new Date(),
          issuedById: staff.id,
        },
      });

  await fillReceiptItems(receipt.id, memberId, year);

  await logAudit({
    churchId: staff.churchId,
    action: "ISSUE",
    entity: "DonationReceipt",
    entityId: receipt.id,
    summary: `${year}년 기부금영수증 직접 발급: ${member.name}`,
    userId: staff.id,
  });

  revalidatePath("/receipts");
  redirect(`/receipts/${receipt.id}?ok=issued`);
}

/** 발급된 영수증의 금액을 최신 장부로 다시 맞춘다. */
export async function refreshReceipt(id: string) {
  const staff = await requireStaff();
  const receipt = await prisma.donationReceipt.findUnique({ where: { id } });
  if (!receipt || receipt.churchId !== staff.churchId) redirect("/receipts");

  await fillReceiptItems(receipt.id, receipt.memberId, receipt.year);

  await logAudit({
    churchId: staff.churchId,
    action: "UPDATE",
    entity: "DonationReceipt",
    entityId: id,
    summary: `${receipt.year}년 기부금영수증 금액 재계산: ${receipt.donorName}`,
    userId: staff.id,
  });

  revalidatePath(`/receipts/${id}`);
  redirect(`/receipts/${id}?ok=refreshed`);
}

/** 로그인한 사람이 이 영수증을 볼 수 있는지 확인한다. */
export async function canViewReceipt(receiptMemberId: string) {
  const user = await getSession();
  if (!user) return false;
  if (STAFF_ROLES.includes(user.role)) return true;
  return user.memberId === receiptMemberId;
}

/* ── 교회: 한꺼번에 발급 · 신청 안내 ───────────────────── */

/**
 * 한 해 영수증 대상 교인 모두에게 한꺼번에 발급한다.
 * 주민등록번호는 그해 신청서나 예전 영수증에 적힌 것을 다시 쓴다.
 * 번호가 없는 분은 건너뛴다. ('번호 없어도 발급'을 고르면 빈칸으로 발급)
 */
export async function issueReceiptsForYear(formData: FormData) {
  const staff = await requireFinance();
  const year = Number(formData.get("year"));
  if (!Number.isInteger(year) || year < 2000 || year > new Date().getFullYear()) redirect("/receipts?error=input");
  const includeNoRegNo = formData.get("includeNoRegNo") === "1";

  const targets = await getReceiptTargets(staff.churchId, year);
  let issued = 0;
  let skipped = 0;

  for (const t of targets) {
    if (t.receipt?.status === "ISSUED") continue;
    const existing = t.receipt
      ? await prisma.donationReceipt.findUnique({ where: { id: t.receipt.id } })
      : null;
    const regNoEnc = existing?.donorRegNoEnc ?? (await savedRegNoEnc(t.memberId));
    if (!regNoEnc && !includeNoRegNo) {
      skipped++;
      continue;
    }
    const member = await prisma.member.findUnique({
      where: { id: t.memberId },
      select: { name: true, phone: true, address: true, addressDetail: true },
    });
    if (!member) continue;
    const address =
      existing?.donorAddress ?? ([member.address, member.addressDetail].filter(Boolean).join(" ") || null);

    const receipt = existing
      ? await prisma.donationReceipt.update({
          where: { id: existing.id },
          data: {
            status: "ISSUED",
            issuedAt: new Date(),
            issuedById: staff.id,
            donorRegNoEnc: regNoEnc,
            donorAddress: address,
            rejectReason: null,
          },
        })
      : await prisma.donationReceipt.create({
          data: {
            churchId: staff.churchId,
            receiptNo: await nextReceiptNo(staff.churchId, year),
            year,
            memberId: t.memberId,
            donorName: member.name,
            donorRegNoEnc: regNoEnc,
            donorAddress: address,
            donorPhone: member.phone,
            status: "ISSUED",
            issuedAt: new Date(),
            issuedById: staff.id,
          },
        });
    const total = await fillReceiptItems(receipt.id, t.memberId, year);
    issued++;

    await notifyMember(t.memberId, {
      title: "기부금영수증이 발급되었습니다",
      body: `${year}년 귀속 · ${won(total)}. 눌러서 확인하고 인쇄하세요.`,
      url: `/my/receipts/${receipt.id}`,
      tag: `receipt-${receipt.id}`,
    }).catch(() => {});
  }

  await logAudit({
    churchId: staff.churchId,
    action: "ISSUE",
    entity: "DonationReceipt",
    summary: `${year}년 기부금영수증 한꺼번에 발급: ${issued}건${skipped ? `, 주민번호 없어 건너뜀 ${skipped}명` : ""}`,
    userId: staff.id,
  });

  revalidatePath("/receipts");
  revalidatePath("/my/receipts");
  redirect(`/receipts?year=${year}&ok=bulk&n=${issued}&skip=${skipped}`);
}

/** 아직 영수증을 받지 않은 교인에게 앱에서 신청하라고 알림을 보낸다. */
export async function remindReceiptRequests(formData: FormData) {
  const staff = await requireFinance();
  const year = Number(formData.get("year"));
  if (!Number.isInteger(year)) redirect("/receipts?error=input");

  const targets = await getReceiptTargets(staff.churchId, year);
  let sent = 0;
  for (const t of targets) {
    if (!t.hasAccount) continue;
    if (t.receipt && (t.receipt.status === "ISSUED" || t.receipt.status === "REQUESTED")) continue;
    await notifyMember(t.memberId, {
      title: `${year}년 기부금영수증을 받으세요`,
      body: `${year}년에 드린 헌금 ${won(t.deductible)}. 앱에서 주민등록번호와 주소만 적으면 바로 받을 수 있습니다.`,
      url: "/my/receipts",
      tag: `receipt-remind-${year}`,
    }).catch(() => {});
    sent++;
  }

  await logAudit({
    churchId: staff.churchId,
    action: "NOTIFY",
    entity: "DonationReceipt",
    summary: `${year}년 기부금영수증 신청 안내 알림: ${sent}명`,
    userId: staff.id,
  });

  redirect(`/receipts?year=${year}&ok=reminded&n=${sent}`);
}
