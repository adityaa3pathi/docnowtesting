-- P12 S2: reminder settings per person, and the opt-in to medicine reminders per consultation.
CREATE TABLE "NotificationPreference" (
    "userId" TEXT NOT NULL,
    "medicineRemindersOn" BOOLEAN NOT NULL DEFAULT true,
    "medicineMorning" TEXT NOT NULL DEFAULT '08:00',
    "medicineAfternoon" TEXT NOT NULL DEFAULT '14:00',
    "medicineNight" TEXT NOT NULL DEFAULT '21:00',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("userId")
);

CREATE TABLE "MedicineReminderPlan" (
    "id" TEXT NOT NULL,
    "consultationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "endsOn" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MedicineReminderPlan_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MedicineReminderPlan_consultationId_userId_key" ON "MedicineReminderPlan"("consultationId", "userId");
CREATE INDEX "MedicineReminderPlan_enabled_endsOn_idx" ON "MedicineReminderPlan"("enabled", "endsOn");

ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MedicineReminderPlan" ADD CONSTRAINT "MedicineReminderPlan_consultationId_fkey" FOREIGN KEY ("consultationId") REFERENCES "Consultation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MedicineReminderPlan" ADD CONSTRAINT "MedicineReminderPlan_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
