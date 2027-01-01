-- 잔액 조정: 장부와 실제 통장 잔액의 차이(시작 잔액, 이자·수수료 등)를 메우는 기록
CREATE TABLE "BalanceAdjustment" (
    "id" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "amount" INTEGER NOT NULL,
    "note" TEXT,
    "churchId" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BalanceAdjustment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "BalanceAdjustment_churchId_date_idx" ON "BalanceAdjustment"("churchId", "date");

ALTER TABLE "BalanceAdjustment" ADD CONSTRAINT "BalanceAdjustment_churchId_fkey" FOREIGN KEY ("churchId") REFERENCES "Church"("id") ON DELETE CASCADE ON UPDATE CASCADE;
