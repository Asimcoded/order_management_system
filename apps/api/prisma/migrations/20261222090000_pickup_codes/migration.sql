-- Pickup codes (TASKS P4-01). Orders from before this have none.
ALTER TABLE "orders" ADD COLUMN "pickup_code" CHAR(4);

-- CreateIndex
CREATE UNIQUE INDEX "orders_tenant_id_business_date_pickup_code_key" ON "orders"("tenant_id", "business_date", "pickup_code");
