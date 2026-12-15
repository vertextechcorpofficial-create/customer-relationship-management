"use client";

import { Fragment, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  AlertTriangle,
  CheckCheck,
  MoveHorizontal,
  PackageCheck,
  RefreshCw,
  Search,
  ShoppingCart,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { useAllocationWorkspace } from "../hooks/useAllocationWorkspace";
import { quantity, quantityText } from "../domain/quantities";
import { canonicalUnit } from "../domain/units";
import { allocationProvider } from "../providers/allocationProvider";
import type {
  AllocationLine,
  AllocationOrder,
  AllocationSnapshot,
  ReportedInventory,
} from "../types";
import { Matrix } from "./AllocationMatrix";

type ProductRow = {
  key: string;
  warehouseId: number;
  productId: number;
  supplierId: number | null;
  product: string;
  sku: string;
  unit: string;
  supplier: string;
};
type Draft = Record<number, string>;
type ProductMetric = {
  product: ProductRow;
  lines: { order: AllocationOrder; line: AllocationLine }[];
  stock: bigint | null;
  demand: bigint;
  planned: bigint;
  remaining: bigint | null;
};

const rowKey = (order: AllocationOrder, line: AllocationLine) =>
  `${order.warehouseId}:${line.productId}:${order.supplierId ?? "unknown"}:${canonicalUnit(line.unit)}`;
const stockWarehouseId = (stock: ReportedInventory) =>
  Number(
    stock.key.split(":")[0] === "demand"
      ? stock.key.split(":")[1]
      : stock.key.split(":")[0],
  );
export const orderStateLabel = (state: AllocationOrder["allocationState"]) =>
  state === "Legacy full"
    ? "Previously allocated"
    : state === "Legacy partial"
      ? "Partially allocated"
      : state;
const orderStateTone = (state: AllocationOrder["allocationState"]) =>
  state === "Legacy full"
    ? "border-slate-300 bg-slate-100 text-slate-700"
    : state === "Legacy partial"
      ? "border-blue-200 bg-blue-50 text-blue-800"
      : state === "Blocked"
        ? "border-red-200 bg-red-50 text-red-800"
        : "border-amber-200 bg-amber-50 text-amber-800";

export default function AllocationWorkspace() {
  const workspace = useAllocationWorkspace();
  if (workspace.loading && !workspace.snapshot)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading orders and inventory...
      </p>
    );
  if (workspace.error && !workspace.snapshot)
    return (
      <p role="alert" className="text-sm text-destructive">
        {workspace.error}
      </p>
    );
  if (!workspace.snapshot) return null;
  return (
    <Workspace
      snapshot={workspace.snapshot}
      warehouses={workspace.context?.warehouses || []}
      onRefresh={workspace.refresh}
    />
  );
}

function Workspace({
  snapshot,
  warehouses,
  onRefresh,
}: {
  snapshot: AllocationSnapshot;
  warehouses: { id: number; name: string }[];
  onRefresh: () => void;
}) {
  const initial = useMemo(
    () =>
      Object.fromEntries(
        snapshot.orders.flatMap((order) =>
          order.lines.map((line) => [line.id, line.legacyAllocated || "0"]),
        ),
      ) as Draft,
    [snapshot.orders],
  );
  const [draft, setDraft] = useState<Draft>(initial);
  const [saved, setSaved] = useState<Draft>(initial);
  const [selectedKey, setSelectedKey] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<number, string>>({});

  const products = useMemo(() => {
    const map = new Map<string, ProductRow>();
    snapshot.orders.forEach((order) =>
      order.lines.forEach((line) => {
        const key = rowKey(order, line);
        if (!map.has(key))
          map.set(key, {
            key,
            warehouseId: order.warehouseId,
            productId: line.productId,
            supplierId: order.supplierId,
            product: line.product,
            sku: line.sku,
            unit: line.unit,
            supplier: order.supplier,
          });
      }),
    );
    return [...map.values()];
  }, [snapshot.orders]);
  const inventory = useMemo(() => {
    const map = new Map<string, ReportedInventory[]>();
    snapshot.inventory.forEach((item) => {
      const key = `${stockWarehouseId(item)}:${item.productId}:${item.supplierId ?? "unknown"}:${canonicalUnit(item.unit)}`;
      map.set(key, [...(map.get(key) || []), item]);
    });
    return map;
  }, [snapshot.inventory]);
  const metrics = useMemo(
    () =>
      products.map((product) => {
        const lines = snapshot.orders.flatMap((order) =>
          order.lines
            .filter((line) => rowKey(order, line) === product.key)
            .map((line) => ({ order, line })),
        );
        const stockRows = inventory.get(product.key) || [];
        const stock =
          stockRows.length === 1 &&
          !stockRows[0].ambiguous &&
          stockRows[0].reportedStock !== null
            ? quantity(stockRows[0].reportedStock)
            : null;
        const demand = lines.reduce(
          (sum, item) => sum + quantity(item.line.ordered),
          0n,
        );
        const planned = lines.reduce(
          (sum, item) => sum + quantity(draft[item.line.id] || "0"),
          0n,
        );
        return {
          product,
          lines,
          stock,
          demand,
          planned,
          remaining: stock === null ? null : stock - planned,
        };
      }),
    [products, snapshot.orders, inventory, draft],
  );
  const filtered = metrics.filter((item) => {
    const text =
      `${item.product.product} ${item.product.sku} ${item.product.supplier}`.toLowerCase();
    const allocated = item.planned > 0n;
    return (
      (!search || text.includes(search.toLowerCase())) &&
      (status === "all" ||
        status ===
          (item.stock === null
            ? "unverified"
            : item.remaining !== null && item.remaining < 0n
              ? "short"
              : allocated && item.planned >= item.demand
                ? "full"
                : allocated
                  ? "partial"
                  : "needs"))
    );
  });
  const selected =
    metrics.find((item) => item.product.key === selectedKey) ||
    filtered[0] ||
    metrics[0];
  const dirty = Object.keys(draft).filter(
    (id) => (draft[Number(id)] || "0") !== (saved[Number(id)] || "0"),
  );
  const totalOrders = snapshot.orders.length;
  const issueCount = metrics.filter(
    (item) =>
      item.stock === null || (item.remaining !== null && item.remaining < 0n),
  ).length;
  const hasInvalidDraft = Object.values(fieldErrors).some(Boolean);
  const warehouseName = warehouses[0]?.name || "Warehouse - DRY22";

  function update(line: AllocationLine, value: string, pool: typeof selected) {
    value = value.replace(/^0+(?=\d)/, "");
    let message = "";
    try {
      if (!/^\d+(?:\.\d{1,6})?$/.test(value))
        message = "Enter a non-negative quantity with up to 6 decimal places.";
      else if (quantity(value) < quantity(line.served))
        message = `Cannot be below served quantity (${line.served}).`;
      else if (quantity(value) > quantity(line.ordered)) value = line.ordered;
      else if (pool.stock === null)
        message = "Inventory is unverified; refresh stock before allocating.";
      else if (pool.stock !== null) {
        const planned = pool.lines.reduce(
          (sum, item) =>
            sum +
            quantity(
              item.line.id === line.id ? value : draft[item.line.id] || "0",
            ),
          0n,
        );
        if (planned > pool.stock)
          message = `Shared stock limit is ${quantityText(pool.stock)} ${pool.product.unit}.`;
      }
    } catch {
      message = "Enter a valid quantity.";
    }
    setDraft((current) => ({ ...current, [line.id]: value }));
    setFieldErrors((current) => ({ ...current, [line.id]: message }));
    setError(message);
  }
  function dirtyUpdates() {
    return dirty.flatMap((id) => {
      const detailId = Number(id);
      const owner = snapshot.orders.find((order) =>
        order.lines.some((line) => line.id === detailId),
      );
      return owner
        ? [{ orderId: owner.id, detailId, quantity: draft[detailId] || "0" }]
        : [];
    });
  }
  function validateDraftValue(detailId: number, value: string) {
    if (!/^\d+(?:\.\d{1,6})?$/.test(value))
      return "Enter a non-negative quantity with up to 6 decimal places.";
    const owner = snapshot.orders.find((order) =>
      order.lines.some((line) => line.id === detailId),
    );
    const line = owner?.lines.find((item) => item.id === detailId);
    if (!line) return "Allocation line is unavailable; refresh before saving.";
    try {
      if (quantity(value) < quantity(line.served))
        return `Cannot be below served quantity (${line.served}).`;
      const pool = metrics.find((item) => item.lines.some(({ line: itemLine }) => itemLine.id === detailId));
      if (!pool || pool.stock === null)
        return "Inventory is unverified; refresh stock before allocating.";
      const planned = pool.lines.reduce(
        (sum, item) => sum + quantity(draft[item.line.id] || "0"),
        0n,
      );
      if (planned > pool.stock)
        return `Shared stock limit is ${quantityText(pool.stock)} ${pool.product.unit}.`;
    } catch {
      return "Enter a valid quantity.";
    }
    return "";
  }
  async function persistDraft(): Promise<boolean> {
    const updates = dirtyUpdates();
    const dirtyErrors = updates
      .map((update) => validateDraftValue(update.detailId, update.quantity))
      .filter(Boolean);
    if (!updates.length) return true;
    if (dirtyErrors.length) {
      toast.error("Allocation was not saved", {
        description: dirtyErrors.join(" "),
      });
      return false;
    }
    setSaving(true);
    setError("");
    try {
      await allocationProvider.saveAllocations(updates);
      setSaved({ ...draft });
      setFieldErrors({});
      const details = updates.map((update) => {
        const order = snapshot.orders.find((item) => item.id === update.orderId);
        const line = order?.lines.find((item) => item.id === update.detailId);
        return `${order?.number || `Order ${update.orderId}`} · ${line?.product || "Product"} · ${line?.unit || "UOM"} · Allocated ${update.quantity}`;
      });
      toast.success(`Allocation plan saved (${updates.length} line${updates.length === 1 ? "" : "s"})`, {
        description: details.join(" | "),
        duration: 7000,
      });
      return true;
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Allocation save failed.";
      setError(message);
      toast.error("Allocation save failed", { description: message, duration: 7000 });
      return false;
    } finally {
      setSaving(false);
    }
  }
  async function save() {
    await persistDraft();
  }
  function orderEligible(order: AllocationOrder) {
    return order.lines.some(
      (line) => quantity(draft[line.id] || "0") > 0n,
    );
  }
  async function approve(ids: number[]): Promise<boolean> {
    if (!ids.length) {
      toast.error("No allocated orders selected");
      return false;
    }
    if (ids.some((id) => !orderEligible(snapshot.orders.find((order) => order.id === id)!))) {
      toast.error("Selected orders are not eligible for consolidation", { description: "Each selected order must have at least one allocated line." });
      return false;
    }
    if (!(await persistDraft())) return false;
    setSaving(true);
    setError("");
    try {
      await allocationProvider.approveAllocations(ids);
      toast.success("Orders moved to For Consolidation");
      onRefresh();
      return true;
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Approval failed.";
      setError(message);
      toast.error("Approval failed", { description: message, duration: 7000 });
      return false;
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="min-w-0 space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">
            Sales Order Allocation
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Distribute reported warehouse stock across customer sales orders.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="secondary">{warehouseName}</Badge>
          <Button
            variant="outline"
            disabled={saving}
            onClick={() => {
              if (
                !dirty.length ||
                window.confirm("Refresh and discard unsaved changes?")
              )
                onRefresh();
            }}
          >
            <RefreshCw className="mr-2 h-4 w-4" />
            Refresh
          </Button>
        </div>
      </header>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi icon={ShoppingCart} label="Pending orders" value={totalOrders} />
        <Kpi icon={PackageCheck} label="Products" value={products.length} />
        <Kpi
          icon={AlertTriangle}
          label="Items needing attention"
          value={issueCount}
        />
        <Kpi
          icon={CheckCheck}
          label="Unsaved changes"
          value={`${dirty.length} lines`}
        />
      </div>
      {error && (
        <p
          role="alert"
          className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
        >
          {error}
        </p>
      )}
      {false ? (
        <Matrix
          snapshot={snapshot}
          warehouses={warehouses}
          onRefresh={onRefresh}
        />
      ) : false ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(250px,34%)_1fr]">
          <aside className="space-y-3 rounded-xl border p-3">
            <div className="relative">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                className="pl-9"
                placeholder="Search product or SKU..."
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger>
                <SelectValue placeholder="Allocation status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="needs">Needs allocation</SelectItem>
                <SelectItem value="partial">Partially allocated</SelectItem>
                <SelectItem value="full">Fully allocated</SelectItem>
                <SelectItem value="short">Insufficient stock</SelectItem>
                <SelectItem value="unverified">Inventory unverified</SelectItem>
              </SelectContent>
            </Select>
            <div className="max-h-[62vh] space-y-2 overflow-y-auto pr-1">
              {filtered.map((item) => (
                <ProductCard
                  key={item.product.key}
                  item={item}
                  selected={selected?.product.key === item.product.key}
                  onClick={() => setSelectedKey(item.product.key)}
                />
              ))}
              {!filtered.length && (
                <p className="p-6 text-center text-sm text-muted-foreground">
                  No products match the current filters.
                </p>
              )}
            </div>
          </aside>
          <ProductDetail
            selected={selected}
            draft={draft}
            saved={saved}
            saving={saving}
            invalid={hasInvalidDraft}
            onUpdate={update}
            onDiscard={() => {
              setDraft({ ...saved });
              setFieldErrors({});
            }}
            onSave={save}
          />
        </div>
      ) : true ? (
        <OrderSelectionQueue
          snapshot={snapshot}
          metrics={metrics}
          draft={draft}
          saved={saved}
          search={search}
          setSearch={setSearch}
          saving={saving}
          onUpdate={update}
          onSave={save}
          onDiscard={() => {
            setDraft({ ...saved });
            setFieldErrors({});
          }}
          onApprove={approve}
          error={error}
        />
      ) : (
        <ReviewView
          snapshot={snapshot}
          draft={draft}
          saved={saved}
          dirty={dirty.length}
          saving={saving}
          onSave={save}
          onDiscard={() => {
            setDraft({ ...saved });
            setFieldErrors({});
          }}
          onApprove={approve}
        />
      )}
    </div>
  );
}

function Kpi({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof ShoppingCart;
  label: string;
  value: string | number;
}) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <div className="flex items-center gap-2 text-muted-foreground">
        <Icon className="h-4 w-4" />
        <span className="text-xs">{label}</span>
      </div>
      <strong className="mt-1 block text-xl">{value}</strong>
    </div>
  );
}
function ProductCard({
  item,
  selected,
  onClick,
}: {
  item: ProductMetric;
  selected: boolean;
  onClick: () => void;
}) {
  const full = item.planned >= item.demand;
  const label =
    item.stock === null
      ? "Inventory unverified"
      : item.remaining !== null && item.remaining < 0n
        ? "Insufficient stock"
        : full
          ? "Fully allocated"
          : item.planned > 0n
            ? "Partially allocated"
            : "Needs allocation";
  const tone =
    label === "Fully allocated"
      ? "border-green-200 bg-green-50 text-green-800"
      : label === "Partially allocated"
        ? "border-blue-200 bg-blue-50 text-blue-800"
        : label === "Needs allocation"
          ? "border-amber-200 bg-amber-50 text-amber-800"
          : label === "Insufficient stock"
            ? "border-red-200 bg-red-50 text-red-800"
            : "border-slate-200 bg-slate-50 text-slate-700";
  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full rounded-lg border p-3 text-left transition ${selected ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-muted/50"}`}
    >
      <div className="flex justify-between gap-2">
        <span className="font-semibold">{item.product.product}</span>
        <Badge variant="outline" className={tone}>
          {label}
        </Badge>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        SKU {item.product.sku} · {item.product.unit}
      </p>
      <p className="mt-2 text-xs">
        {item.lines.length} customer order{item.lines.length === 1 ? "" : "s"} ·
        Demand {quantityText(item.demand)} · Planned{" "}
        {quantityText(item.planned)}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        {item.stock === null
          ? "Stock unavailable for verification"
          : `Reported stock: ${quantityText(item.stock)}`}
      </p>
    </button>
  );
}

function ProductDetail({
  selected,
  draft,
  saved,
  saving,
  invalid,
  onUpdate,
  onDiscard,
  onSave,
}: {
  selected: ProductMetric | undefined;
  draft: Draft;
  saved: Draft;
  saving: boolean;
  invalid: boolean;
  onUpdate: (line: AllocationLine, value: string, pool: ProductMetric) => void;
  onDiscard: () => void;
  onSave: () => void;
}) {
  if (!selected)
    return (
      <div className="rounded-xl border p-10 text-center text-muted-foreground">
        Select a product to review its competing orders.
      </div>
    );
  const hasDirty = Object.keys(draft).some(
    (id) => draft[Number(id)] !== saved[Number(id)],
  );
  return (
    <section className="flex min-h-0 max-h-[calc(100vh-13rem)] min-w-0 flex-col rounded-xl border">
      <div className="shrink-0 border-b p-5">
        <div className="flex flex-wrap justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">
              {selected.product.product}
            </h2>
            <p className="text-sm text-muted-foreground">
              SKU {selected.product.sku} · {selected.product.unit} · Supplier:{" "}
              {selected.product.supplier || "Unknown"}
            </p>
          </div>
          <Badge variant="outline">Reported stock · not reserved</Badge>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Metric
            label="Reported stock"
            value={
              selected.stock === null
                ? "Unverified"
                : quantityText(selected.stock)
            }
          />
          <Metric label="Total demand" value={quantityText(selected.demand)} />
          <Metric label="Planned" value={quantityText(selected.planned)} />
          <Metric
            label="Remaining"
            value={
              selected.remaining === null
                ? "Unknown"
                : quantityText(selected.remaining)
            }
          />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-auto p-4">
        <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted-foreground">
          Customer sales orders
        </h3>
        <div className="min-w-[640px] space-y-2">
          {selected.lines.map((item) => {
            const value = draft[item.line.id] || "0";
            const dirty = value !== (saved[item.line.id] || "0");
            const locked = selected.stock === null || selected.stock <= 0n || item.line.quantityIssue;
            return (
              <div
                key={item.line.id}
                className="grid grid-cols-[1.5fr_.7fr_.7fr_1fr] items-center gap-3 rounded-lg border p-3"
              >
                <div>
                  <p className="font-medium">
                    {item.order.customer || "Unknown customer"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    SO: {item.order.number} ·{" "}
                    {item.order.salesman || "Salesman unavailable"}
                  </p>
                </div>
                <span className="text-sm">
                  {item.line.ordered} {item.line.unit}
                </span>
                <span className="text-sm text-muted-foreground">
                  Saved {saved[item.line.id] || "0"}
                </span>
                <div className="flex items-center gap-2">
                  <Input
                    aria-label={`Allocation for ${item.order.number}`}
                    type="number"
                    min={item.line.served}
                    max={item.line.ordered}
                    step="any"
                    value={value}
                    disabled={saving || locked}
                    onChange={(event) =>
                      onUpdate(item.line, event.target.value, selected)
                    }
                    className={dirty ? "border-blue-400 bg-blue-50" : ""}
                  />
                  {dirty && <Badge variant="outline">Unsaved</Badge>}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <div className="sticky bottom-0 z-10 flex shrink-0 flex-wrap justify-end gap-2 border-t bg-background/95 p-4 shadow-[0_-4px_12px_rgba(0,0,0,.06)]">
        <Button
          variant="outline"
          disabled={!hasDirty || saving}
          onClick={onDiscard}
        >
          Discard changes
        </Button>
        <Button disabled={saving || !hasDirty || invalid} onClick={onSave}>
          {saving ? "Saving..." : "Save allocation plan"}
        </Button>
      </div>
    </section>
  );
}
function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md bg-muted/50 p-2">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="font-semibold">{value}</p>
    </div>
  );
}

export function LegacyOrderAllocationView({
  snapshot,
  metrics,
  draft,
  saved,
  search,
  setSearch,
  saving,
  onUpdate,
  onSave,
  onDiscard,
  onApprove,
}: {
  snapshot: AllocationSnapshot;
  metrics: ProductMetric[];
  draft: Draft;
  saved: Draft;
  search: string;
  setSearch: (value: string) => void;
  saving: boolean;
  onUpdate: (line: AllocationLine, value: string, pool: ProductMetric) => void;
  onSave: () => void;
  onDiscard: () => void;
  onApprove: (ids: number[]) => Promise<boolean>;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const [allocationFilter, setAllocationFilter] = useState("all");
  const [workflowFilter, setWorkflowFilter] = useState("all");
  const [supplierFilter, setSupplierFilter] = useState("all");
  const orders = snapshot.orders.filter(
    (order) =>
      (!search ||
        `${order.number} ${order.customer} ${order.customerCode}`
          .toLowerCase()
          .includes(search.toLowerCase())) &&
      (allocationFilter === "all" ||
        order.allocationState === allocationFilter) &&
      (workflowFilter === "all" || order.workflow === workflowFilter) &&
      (supplierFilter === "all" || order.supplier === supplierFilter),
  );
  const order = orders.find((item) => item.id === selected) || orders[0];
  if (!order)
    return (
      <div className="grid gap-4 lg:grid-cols-[minmax(250px,34%)_1fr]">
        <aside className="space-y-3 rounded-xl border p-3">
          <Input
            placeholder="Search customer or order..."
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <Select value={allocationFilter} onValueChange={setAllocationFilter}>
            <SelectTrigger>
              <SelectValue placeholder="Allocation status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All allocation statuses</SelectItem>
              <SelectItem value="Unallocated">Unallocated</SelectItem>
              <SelectItem value="Legacy partial">
                Partially allocated
              </SelectItem>
              <SelectItem value="Legacy full">Previously allocated</SelectItem>
              <SelectItem value="Blocked">Blocked</SelectItem>
            </SelectContent>
          </Select>
          <Select value={workflowFilter} onValueChange={setWorkflowFilter}>
            <SelectTrigger>
              <SelectValue placeholder="Order workflow" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All order workflows</SelectItem>
              {[
                ...new Set(
                  snapshot.orders.map((item) => item.workflow).filter(Boolean),
                ),
              ].map((workflow) => (
                <SelectItem key={workflow} value={workflow}>
                  {workflow}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={supplierFilter} onValueChange={setSupplierFilter}>
            <SelectTrigger>
              <SelectValue placeholder="Supplier" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All suppliers</SelectItem>
              {[
                ...new Set(
                  snapshot.orders.map((item) => item.supplier).filter(Boolean),
                ),
              ].map((supplier) => (
                <SelectItem key={supplier} value={supplier}>
                  {supplier}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            className="w-full"
            onClick={() => {
              setSearch("");
              setAllocationFilter("all");
              setWorkflowFilter("all");
              setSupplierFilter("all");
            }}
          >
            Clear filters
          </Button>
        </aside>
        <section className="rounded-xl border p-10 text-center">
          <p className="font-medium">No orders match the selected filters.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Clear one or more filters to show available sales orders.
          </p>
        </section>
      </div>
    );
  const dirty = order.lines.some(
    (line) => (draft[line.id] || "0") !== (saved[line.id] || "0"),
  );
  const eligible = order.lines.some(
    (line) =>
      quantity(draft[line.id] || "0") >= quantity(line.ordered) &&
      quantity(line.ordered) > 0n,
  );
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(250px,34%)_1fr]">
      <aside className="space-y-3 rounded-xl border p-3">
        <Input
          placeholder="Search customer or order..."
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <div className="grid gap-2 sm:grid-cols-2">
          <Select value={allocationFilter} onValueChange={setAllocationFilter}>
            <SelectTrigger aria-label="Filter allocation status">
              <SelectValue placeholder="Allocation status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All allocation statuses</SelectItem>
              <SelectItem value="Unallocated">Unallocated</SelectItem>
              <SelectItem value="Legacy partial">
                Partially allocated
              </SelectItem>
              <SelectItem value="Legacy full">Previously allocated</SelectItem>
              <SelectItem value="Blocked">Blocked</SelectItem>
            </SelectContent>
          </Select>
          <Select value={workflowFilter} onValueChange={setWorkflowFilter}>
            <SelectTrigger aria-label="Filter order workflow">
              <SelectValue placeholder="Order workflow" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All order workflows</SelectItem>
              {[
                ...new Set(
                  snapshot.orders
                    .map((order) => order.workflow)
                    .filter(Boolean),
                ),
              ].map((workflow) => (
                <SelectItem key={workflow} value={workflow}>
                  {workflow}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={supplierFilter} onValueChange={setSupplierFilter}>
            <SelectTrigger aria-label="Filter supplier">
              <SelectValue placeholder="Supplier" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All suppliers</SelectItem>
              {[
                ...new Set(
                  snapshot.orders
                    .map((order) => order.supplier)
                    .filter(Boolean),
                ),
              ].map((supplier) => (
                <SelectItem key={supplier} value={supplier}>
                  {supplier}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="rounded-md border bg-muted/30 p-2 text-[11px]">
          <p className="mb-1 font-semibold text-muted-foreground">
            Status legend
          </p>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                "Unallocated",
                "Partially allocated",
                "Previously allocated",
                "Blocked",
              ] as const
            ).map((label) => (
              <Badge
                key={label}
                variant="outline"
                className={orderStateTone(
                  label === "Previously allocated"
                    ? "Legacy full"
                    : label === "Partially allocated"
                      ? "Legacy partial"
                      : label === "Blocked"
                        ? "Blocked"
                        : "Unallocated",
                )}
              >
                {label}
              </Badge>
            ))}
          </div>
        </div>
        <div className="max-h-[62vh] space-y-2 overflow-y-auto">
          {orders.map((item) => (
            <button
              type="button"
              key={item.id}
              onClick={() => setSelected(item.id)}
              className={`w-full rounded-lg border p-3 text-left ${order.id === item.id ? "border-primary bg-primary/5" : "hover:bg-muted/50"}`}
            >
              <p className="font-semibold">{item.number}</p>
              <p className="text-sm">{item.customer}</p>
              <Badge
                variant="outline"
                className={`mt-2 ${orderStateTone(item.allocationState)}`}
              >
                {orderStateLabel(item.allocationState)}
              </Badge>
            </button>
          ))}
        </div>
      </aside>
      <section className="flex min-h-0 max-h-[calc(100vh-13rem)] flex-col rounded-xl border">
        <div className="shrink-0 border-b p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">{order.customer}</h2>
              <p className="text-sm text-muted-foreground">
                {order.number} · {order.salesman || "Salesman unavailable"} ·{" "}
                {order.workflow}
              </p>
            </div>
            <Badge variant="outline">
              {eligible ? "Fully allocated line" : "Incomplete"}
            </Badge>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            Edit quantities below, save the allocation plan, then approve this
            order for consolidation once a line is fully allocated.
          </p>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="space-y-2">
            {order.lines.map((line) => {
              const pool = metrics.find(
                (item) =>
                  item.product.key ===
                  `${order.warehouseId}:${line.productId}:${order.supplierId ?? "unknown"}:${canonicalUnit(line.unit)}`,
              );
              const value = draft[line.id] || "0";
              const isDirty = value !== (saved[line.id] || "0");
              const locked = !pool || pool.stock === null || pool.stock <= 0n || line.quantityIssue;
              return (
                <div
                  key={line.id}
                  className="grid gap-3 rounded-lg border p-3 sm:grid-cols-[1.5fr_.7fr_.7fr_1fr]"
                >
                  <div>
                    <p className="font-medium">{line.product}</p>
                    <p className="text-xs text-muted-foreground">
                      SKU {line.sku} · {line.unit}
                    </p>
                  </div>
                  <span className="text-sm">{line.ordered} ordered</span>
                  <span className="text-sm text-muted-foreground">
                    Saved {saved[line.id] || "0"}
                  </span>
                  <div className="flex items-center gap-2">
                    <Input
                      aria-label={`Allocation for ${order.number} ${line.product}`}
                      type="number"
                      min={line.served}
                      max={line.ordered}
                      step="any"
                      value={value}
                      disabled={saving || locked}
                      onChange={(event) =>
                        pool && onUpdate(line, event.target.value, pool)
                      }
                    />
                    {isDirty && <Badge variant="outline">Unsaved</Badge>}
                  </div>
                  {locked && (
                      <p className="text-xs text-amber-700 sm:col-span-6">
                      {!pool || pool.stock === null
                        ? "Inventory is unverified for this product/UOM."
                        : "This line requires reconciliation before editing."}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        <div className="sticky bottom-0 z-10 flex flex-wrap justify-end gap-2 border-t bg-background/95 p-4 shadow-[0_-4px_12px_rgba(0,0,0,.06)">
          <Button
            variant="outline"
            disabled={!dirty || saving}
            onClick={onDiscard}
          >
            Discard changes
          </Button>
          <Button disabled={!dirty || saving} onClick={onSave}>
            Save allocation plan
          </Button>
          <Button
            variant="secondary"
            className="bg-green-600 text-white hover:bg-green-700 disabled:bg-green-200 disabled:text-green-700"
            disabled={!eligible || dirty || saving}
            onClick={() => onApprove([order.id])}
          >
            <CheckCheck className="mr-2 h-4 w-4" />
            Approve → Consolidation
          </Button>
        </div>
      </section>
    </div>
  );
}

function OrderSelectionQueue({
  snapshot,
  metrics,
  draft,
  saved,
  search,
  setSearch,
  saving,
  onUpdate,
  onSave,
  onDiscard,
  onApprove,
  error,
}: {
  snapshot: AllocationSnapshot;
  metrics: ProductMetric[];
  draft: Draft;
  saved: Draft;
  search: string;
  setSearch: (value: string) => void;
  saving: boolean;
  onUpdate: (line: AllocationLine, value: string, pool: ProductMetric) => void;
  onSave: () => void;
  onDiscard: () => void;
  onApprove: (ids: number[]) => Promise<boolean>;
  error: string;
}) {
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [allocationFilter, setAllocationFilter] = useState("all");
  const [workflowFilter, setWorkflowFilter] = useState("all");
  const [supplierFilter, setSupplierFilter] = useState("all");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [approvalIds, setApprovalIds] = useState<number[] | null>(null);
  const orders = snapshot.orders.filter(
    (order) =>
      (!search ||
        `${order.number} ${order.customer} ${order.customerCode}`
          .toLowerCase()
          .includes(search.toLowerCase())) &&
      (allocationFilter === "all" ||
        order.allocationState === allocationFilter) &&
      (workflowFilter === "all" || order.workflow === workflowFilter) &&
      (supplierFilter === "all" || order.supplier === supplierFilter),
  );
  const selectedOrders = snapshot.orders.filter((order) =>
    selectedIds.includes(order.id),
  );
  const dirtyIds = selectedOrders.flatMap((order) =>
    order.lines
      .filter((line) => (draft[line.id] || "0") !== (saved[line.id] || "0"))
      .map((line) => line.id),
  );
  const eligibleIds = selectedOrders
    .filter((order) =>
      order.lines.some(
        (line) => quantity(draft[line.id] || "0") > 0n,
      ),
    )
    .map((order) => order.id);
  const toggle = (id: number) =>
    setSelectedIds((current) =>
      current.includes(id)
        ? current.filter((value) => value !== id)
        : [...current, id],
    );
  const clearFilters = () => {
    setSearch("");
    setAllocationFilter("all");
    setWorkflowFilter("all");
    setSupplierFilter("all");
  };
  return (
    <div className="space-y-4">
      <div className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-background/95 p-3 shadow-sm backdrop-blur">
        <div>
          <p className="font-semibold">Sales order queue</p>
          <p className="text-sm text-muted-foreground">
            Select orders to allocate together. {selectedIds.length} selected.
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            className="bg-green-600 text-white hover:bg-green-700 disabled:bg-green-200 disabled:text-green-700"
            disabled={!selectedIds.length}
            onClick={() => setDialogOpen(true)}
          >
            Allocate selected ({selectedIds.length})
          </Button>
        </div>
      </div>
      <div className="grid gap-2 md:grid-cols-[1.5fr_1fr_1fr_1fr]">
        <Input
          placeholder="Search customer or order..."
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Select value={allocationFilter} onValueChange={setAllocationFilter}>
          <SelectTrigger>
            <SelectValue placeholder="Allocation status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All allocation statuses</SelectItem>
            <SelectItem value="Unallocated">Unallocated</SelectItem>
            <SelectItem value="Legacy partial">Partially allocated</SelectItem>
            <SelectItem value="Legacy full">Previously allocated</SelectItem>
            <SelectItem value="Blocked">Blocked</SelectItem>
          </SelectContent>
        </Select>
        <Select value={workflowFilter} onValueChange={setWorkflowFilter}>
          <SelectTrigger>
            <SelectValue placeholder="Order workflow" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All order workflows</SelectItem>
            {[
              ...new Set(
                snapshot.orders.map((order) => order.workflow).filter(Boolean),
              ),
            ].map((workflow) => (
              <SelectItem key={workflow} value={workflow}>
                {workflow}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={supplierFilter} onValueChange={setSupplierFilter}>
          <SelectTrigger>
            <SelectValue placeholder="Supplier" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All suppliers</SelectItem>
            {[
              ...new Set(
                snapshot.orders.map((order) => order.supplier).filter(Boolean),
              ),
            ].map((supplier) => (
              <SelectItem key={supplier} value={supplier}>
                {supplier}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="rounded-md border bg-muted/30 p-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-muted-foreground">
            Status legend
          </span>
          {(
            [
              "Unallocated",
              "Partially allocated",
              "Previously allocated",
              "Blocked",
            ] as const
          ).map((label) => (
            <Badge
              key={label}
              variant="outline"
              className={orderStateTone(
                label === "Previously allocated"
                  ? "Legacy full"
                  : label === "Partially allocated"
                    ? "Legacy partial"
                    : label === "Blocked"
                      ? "Blocked"
                      : "Unallocated",
              )}
            >
              {label}
            </Badge>
          ))}
        </div>
      </div>
      {!orders.length ? (
        <div className="rounded-xl border p-10 text-center">
          <p className="font-medium">No orders match the selected filters.</p>
          <Button variant="link" onClick={clearFilters}>
            Clear filters
          </Button>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left">
              <tr>
                <th className="w-12 p-3">
                  <input
                    type="checkbox"
                    aria-label="Select visible orders"
                    checked={
                      orders.length > 0 &&
                      orders.every((order) => selectedIds.includes(order.id))
                    }
                    onChange={(event) =>
                      setSelectedIds(
                        event.target.checked
                          ? [
                              ...new Set([
                                ...selectedIds,
                                ...orders.map((order) => order.id),
                              ]),
                            ]
                          : selectedIds.filter(
                              (id) => !orders.some((order) => order.id === id),
                            ),
                      )
                    }
                  />
                </th>
                <th className="p-3">Order Number</th>
                <th className="p-3">Customer</th>
                <th className="p-3">Supplier</th>
                <th className="p-3">Workflow</th>
                <th className="p-3">Allocation Status</th>
                <th className="p-3">Lines</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((order) => (
                <tr
                  key={order.id}
                  className={`border-t ${selectedIds.includes(order.id) ? "bg-primary/5" : "hover:bg-muted/30"}`}
                >
                  <td className="p-3">
                    <input
                      type="checkbox"
                      aria-label={`Select ${order.number}`}
                      checked={selectedIds.includes(order.id)}
                      onChange={() => toggle(order.id)}
                    />
                  </td>
                  <td className="p-3 font-semibold">{order.number}</td>
                  <td className="p-3">{order.customer}</td>
                  <td className="p-3">{order.supplier || "—"}</td>
                  <td className="p-3">{order.workflow}</td>
                  <td className="p-3">
                    <Badge
                      variant="outline"
                      className={orderStateTone(order.allocationState)}
                    >
                      {orderStateLabel(order.allocationState)}
                    </Badge>
                  </td>
                  <td className="p-3">{order.lines.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {dialogOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="flex h-[94vh] max-h-[94vh] w-full max-w-[98vw] flex-col rounded-xl bg-background shadow-xl">
            <div className="flex items-start justify-between border-b p-5">
              <div>
                <h2 className="text-lg font-semibold">
                  Allocate selected orders
                </h2>
                <p className="text-sm text-muted-foreground">
                  Assign quantities across {selectedOrders.length} selected
                  sales orders, then save before consolidation.
                </p>
                {error && <p role="alert" className="mt-2 rounded-md border border-destructive/30 bg-destructive/5 p-2 text-xs text-destructive">{error}</p>}
                <p className="mt-2 text-xs text-amber-700">
                  Allocation inputs are enabled only when inventory is verified for the product, supplier, warehouse, and UOM. Disabled inputs require inventory reconciliation first.
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Approving selected orders automatically saves valid unsaved quantities first.
                </p>
              </div>
              <Button variant="ghost" onClick={() => setDialogOpen(false)}>
                Close
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
              <SelectedOrdersAllocationMatrix
                orders={selectedOrders}
                metrics={metrics}
                draft={draft}
                saved={saved}
                saving={saving}
                onUpdate={onUpdate}
              />
            </div>
            <div className="flex flex-wrap justify-end gap-2 border-t bg-background/95 p-4">
              <Button
                variant="outline"
                disabled={!dirtyIds.length || saving}
                onClick={onDiscard}
              >
                Discard changes
              </Button>
              <Button disabled={!dirtyIds.length || saving} onClick={onSave}>
                {saving ? "Saving..." : "Save allocation plan"}
              </Button>
              <Button
                className="bg-green-600 text-white hover:bg-green-700"
                disabled={!eligibleIds.length || saving}
                onClick={() => setApprovalIds(eligibleIds)}
              >
                <CheckCheck className="mr-2 h-4 w-4" />
                Approve selected ({eligibleIds.length})
              </Button>
      </div>
      {approvalIds && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg rounded-xl bg-background shadow-xl">
            <div className="border-b p-5"><h2 className="text-lg font-semibold">Confirm consolidation</h2><p className="mt-1 text-sm text-muted-foreground">The following allocated orders will move to For Consolidation.</p></div>
            <div className="max-h-96 divide-y overflow-y-auto p-3">{selectedOrders.filter(order => approvalIds.includes(order.id)).map(order => { const allocatedLines = order.lines.filter(line => quantity(draft[line.id] || "0") > 0n); return <div key={order.id} className="p-3"><div className="flex items-center justify-between gap-3"><div><p className="font-semibold">{order.number}</p><p className="text-sm text-muted-foreground">{order.customer}</p></div><Badge variant="outline">{allocatedLines.length} allocated lines</Badge></div><div className="mt-3 space-y-1 rounded-md bg-muted/40 p-2">{allocatedLines.map(line => <div key={line.id} className="flex flex-wrap items-center justify-between gap-2 text-sm"><span className="font-medium">{line.product}</span><span className="text-muted-foreground">{line.sku} · {line.unit} · Allocated {draft[line.id] || "0"} of {line.ordered}</span></div>)}</div></div>; })}</div>
             <div className="flex justify-end gap-2 border-t p-4"><Button variant="outline" disabled={saving} onClick={() => setApprovalIds(null)}>Cancel</Button><Button className="bg-green-600 text-white hover:bg-green-700" disabled={saving} onClick={async () => { const success = await onApprove(approvalIds); if (success) { setApprovalIds(null); setDialogOpen(false); } }}>Confirm consolidation</Button></div>
          </div>
        </div>
      )}
    </div>
        </div>
      )}
    </div>
  );
}

type SelectedAllocationRow = {
  key: string;
  product: ProductRow;
  lines: { order: AllocationOrder; line: AllocationLine }[];
};

type SupplierAllocationGroup = {
  key: string;
  supplier: string;
  orders: AllocationOrder[];
  rows: SelectedAllocationRow[];
};

function DraggableTableScroll({ children }: { children: ReactNode }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startScrollLeft: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || (event.target as Element).closest("input,button,a,select,textarea")) return;
    const element = scrollRef.current;
    if (!element) return;
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startScrollLeft: element.scrollLeft };
    element.setPointerCapture(event.pointerId);
    setDragging(true);
    event.preventDefault();
  }
  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    const element = scrollRef.current;
    if (!drag || !element || drag.pointerId !== event.pointerId) return;
    element.scrollLeft = drag.startScrollLeft - (event.clientX - drag.startX);
  }
  function stopDragging(event: ReactPointerEvent<HTMLDivElement>) {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    const element = scrollRef.current;
    if (element?.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
    dragRef.current = null;
    setDragging(false);
  }

  return (
    <div className="relative w-full max-w-full min-w-0">
      <div
        ref={scrollRef}
        className={`w-full max-w-full overflow-x-auto overflow-y-clip overscroll-x-contain pb-3 touch-pan-y ${dragging ? "cursor-grabbing select-none" : "cursor-grab"}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={stopDragging}
        onPointerCancel={stopDragging}
        onDragStart={(event) => event.preventDefault()}
        aria-label="Scrollable allocation table; drag horizontally to view sales orders"
      >
        {children}
      </div>
    </div>
  );
}

function SelectedOrdersAllocationMatrix({
  orders,
  metrics,
  draft,
  saved,
  saving,
  onUpdate,
}: {
  orders: AllocationOrder[];
  metrics: ProductMetric[];
  draft: Draft;
  saved: Draft;
  saving: boolean;
  onUpdate: (line: AllocationLine, value: string, pool: ProductMetric) => void;
}) {
  const metricByKey = useMemo(
    () => new Map(metrics.map((metric) => [metric.product.key, metric])),
    [metrics],
  );
  const groups = useMemo<SupplierAllocationGroup[]>(() => {
    const grouped = new Map<string, SupplierAllocationGroup>();
    for (const order of orders) {
      const key = order.supplierId === null
        ? `name:${order.supplier || "unknown"}`
        : String(order.supplierId);
      const current = grouped.get(key) || {
        key,
        supplier: order.supplier || "Supplier unavailable",
        orders: [],
        rows: [],
      };
      current.orders.push(order);
      for (const line of order.lines) {
        const productKey = rowKey(order, line);
        let row = current.rows.find((item) => item.key === productKey);
        if (!row) {
          row = {
            key: productKey,
            product: {
              key: productKey,
              warehouseId: order.warehouseId,
              productId: line.productId,
              supplierId: order.supplierId,
              product: line.product,
              sku: line.sku,
              unit: line.unit,
              supplier: order.supplier,
            },
            lines: [],
          };
          current.rows.push(row);
        }
        row.lines.push({ order, line });
      }
      grouped.set(key, current);
    }
    return [...grouped.values()]
      .sort((a, b) => a.supplier.localeCompare(b.supplier))
      .map((group) => ({
        ...group,
        orders: [...group.orders].sort((a, b) => a.number.localeCompare(b.number)),
        rows: [...group.rows].sort((a, b) => a.product.product.localeCompare(b.product.product) || a.product.unit.localeCompare(b.product.unit)),
      }));
  }, [orders]);
  const [activeGroupKey, setActiveGroupKey] = useState(groups[0]?.key || "");
  const groupRefs = useRef(new Map<string, HTMLElement>());

  useEffect(() => {
    setActiveGroupKey((current) => groups.some((group) => group.key === current) ? current : groups[0]?.key || "");
    const updateActiveGroup = () => {
      const viewportTop = window.innerHeight * 0.2;
      const viewportBottom = window.innerHeight * 0.72;
      let best: { key: string; distance: number } | null = null;
      for (const group of groups) {
        const element = groupRefs.current.get(group.key);
        if (!element) continue;
        const rect = element.getBoundingClientRect();
        if (rect.bottom <= viewportTop || rect.top >= viewportBottom) continue;
        const distance = Math.abs(rect.top - viewportTop);
        if (!best || distance < best.distance) best = { key: group.key, distance };
      }
      if (best) setActiveGroupKey(best.key);
    };
    const observer = new IntersectionObserver(updateActiveGroup, { threshold: [0, 0.1, 0.5, 1] });
    for (const group of groups) {
      const element = groupRefs.current.get(group.key);
      if (element) observer.observe(element);
    }
    window.addEventListener("scroll", updateActiveGroup, true);
    window.addEventListener("resize", updateActiveGroup);
    updateActiveGroup();
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", updateActiveGroup, true);
      window.removeEventListener("resize", updateActiveGroup);
    };
  }, [groups]);

  if (!groups.length) {
    return <p className="rounded-lg border p-8 text-center text-sm text-muted-foreground">Select at least one sales order to allocate.</p>;
  }

  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-3 text-sm text-blue-950">
        Each checked sales order becomes a column. Orders are separated by supplier so each available-stock pool remains easy to read.
      </div>
      <div className="grid gap-4 lg:grid-cols-[190px_minmax(0,1fr)]">
        <aside className="h-fit rounded-xl border bg-muted/20 p-3 lg:sticky lg:top-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Selected orders</h3>
            <Badge variant="secondary">{orders.length}</Badge>
          </div>
            <p className="mt-1 text-xs text-muted-foreground">Use the links to jump between supplier tables.</p>
            <nav className="mt-3 space-y-3" aria-label="Selected sales orders">
            {groups.map((group, groupIndex) => (
              <div key={group.key}>
                <a
                  className={`block rounded px-1 text-[11px] font-semibold uppercase tracking-wide hover:text-foreground ${activeGroupKey === group.key ? "bg-primary/10 text-primary" : "text-muted-foreground"}`}
                  href={`#allocation-supplier-group-${groupIndex}`}
                  onClick={() => setActiveGroupKey(group.key)}
                  aria-current={activeGroupKey === group.key ? "location" : undefined}
                >
                  {group.supplier}
                </a>
                <div className="mt-1 space-y-1">
                  {group.orders.map((order, index) => (
                    <a
                      key={order.id}
                      className={`block rounded-md px-2 py-1.5 text-xs hover:bg-background ${activeGroupKey === group.key ? "bg-primary/10 text-primary" : ""}`}
                      href={`#allocation-order-${order.id}`}
                      onClick={() => setActiveGroupKey(group.key)}
                    >
                      <span className="font-semibold">SO #{index + 1}</span>
                      <span className="mt-0.5 block truncate text-muted-foreground" title={order.number}>{order.number}</span>
                    </a>
                  ))}
                </div>
              </div>
            ))}
          </nav>
        </aside>
        <div className="min-w-0 space-y-6">
          {groups.map((group, groupIndex) => (
        <section
          id={`allocation-supplier-group-${groupIndex}`}
          ref={(element) => {
            if (element) groupRefs.current.set(group.key, element);
            else groupRefs.current.delete(group.key);
          }}
          key={group.key}
          className="w-full min-w-0 scroll-mt-0 rounded-xl border"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-4 py-3">
            <div>
              <h3 className="font-semibold">{group.supplier}</h3>
              <p className="text-xs text-muted-foreground">{group.orders.length} selected sales order{group.orders.length === 1 ? "" : "s"} · {group.rows.length} product/UOM row{group.rows.length === 1 ? "" : "s"}</p>
            </div>
            <div className="flex items-center gap-3">
              <span className="flex items-center gap-1 text-[11px] text-muted-foreground" aria-hidden="true">
                <MoveHorizontal className="h-3.5 w-3.5" />
                <span>Drag horizontally</span>
              </span>
              <Badge variant="outline">Supplier group</Badge>
            </div>
          </div>
          <DraggableTableScroll>
            <table className="w-max min-w-full table-fixed border-collapse border border-border text-xs">
              <thead className="sticky top-0 z-30 bg-muted">
                <tr className="bg-muted">
                  <th rowSpan={2} className="sticky left-0 z-20 w-[260px] min-w-[260px] border border-border bg-muted p-3 text-left">Product / SKU</th>
                  <th rowSpan={2} className="sticky left-[260px] z-20 w-[90px] min-w-[90px] border border-border bg-muted p-3 text-left">UOM</th>
                  <th rowSpan={2} className="sticky left-[350px] z-20 w-[110px] min-w-[110px] border border-border bg-muted p-3 text-right">Available</th>
                  {group.orders.map((order, index) => (
                    <th id={`allocation-order-${order.id}`} key={order.id} colSpan={2} className="min-w-[240px] border border-border bg-blue-50 p-3 text-left text-blue-950">
                      <span className="block font-semibold">SO #{index + 1}</span>
                      <span className="block max-w-[210px] truncate font-normal" title={order.number}>{order.number}</span>
                    </th>
                  ))}
                  <th rowSpan={2} className="sticky right-0 z-20 w-[130px] min-w-[130px] border border-border bg-muted p-3 text-right">Total</th>
                </tr>
                <tr className="bg-muted/80">
                  {group.orders.map((order) => (
                    <Fragment key={order.id}>
                      <th className="w-[100px] min-w-[100px] border border-border bg-blue-50/80 p-2 text-right text-[11px] text-blue-950">Order Qty</th>
                      <th className="w-[140px] min-w-[140px] border border-border bg-blue-50/80 p-2 text-left text-[11px] text-blue-950">Allocate</th>
                    </Fragment>
                  ))}
                </tr>
              </thead>
              <tbody>
                {group.rows.map((row) => {
                  const pool = metricByKey.get(row.key);
                  const orderQty = row.lines.reduce((sum, item) => sum + quantity(item.line.ordered), 0n);
                  const allocated = row.lines.reduce((sum, item) => sum + quantity(draft[item.line.id] || "0"), 0n);
                  const remaining = pool?.stock === null || !pool ? null : pool.stock - allocated;
                  return (
                    <tr key={row.key} className="border-b border-border odd:bg-muted/10 hover:bg-blue-50/40">
                      <th className="sticky left-0 z-[1] w-[260px] min-w-[260px] border border-border bg-background p-3 text-left font-medium">
                        <span className="block">{row.product.product}</span>
                        <span className="block text-[11px] font-normal text-muted-foreground">{row.product.sku}</span>
                      </th>
                      <td className="sticky left-[260px] z-[1] w-[90px] min-w-[90px] border border-border bg-background p-3">{row.product.unit}</td>
                      <td className="sticky left-[350px] z-[1] w-[110px] min-w-[110px] border border-border bg-background p-3 text-right">
                        {pool?.stock === null || !pool ? <span className="text-amber-700">Unknown</span> : quantityText(pool.stock)}
                      </td>
                      {group.orders.map((order) => {
                        const entries = row.lines.filter((item) => item.order.id === order.id);
                        if (!entries.length) return <Fragment key={order.id}><td className="border border-border p-3 text-center text-muted-foreground">—</td><td className="border border-border p-3 text-center text-muted-foreground">—</td></Fragment>;
                        return (
                          <Fragment key={order.id}>
                          <td className="w-[100px] min-w-[100px] border border-border p-3 text-right align-top font-medium">
                            {quantityText(entries.reduce((sum, item) => sum + quantity(item.line.ordered), 0n))}
                          </td>
                          <td className="w-[140px] min-w-[140px] border border-border p-2 align-top">
                            <div className="space-y-2">
                              {entries.map(({ line }) => {
                                const value = draft[line.id] || "0";
                                const dirty = value !== (saved[line.id] || "0");
                              const locked = !pool || pool.stock === null || pool.stock <= 0n || line.quantityIssue;
                                return (
                                  <div key={line.id}>
                                    <Input
                                      aria-label={`Allocation for ${order.number} ${line.product}`}
                                      type="number"
                                      min={line.served}
                                      max={line.ordered}
                                      step="any"
                                      value={value}
                                      disabled={saving || locked}
                                      onChange={(event) => pool && onUpdate(line, event.target.value, pool)}
                                      className={dirty ? "border-blue-400 bg-blue-50" : ""}
                                    />
                                    <span className="mt-1 block text-[10px] text-muted-foreground">of {line.ordered} ordered · saved {saved[line.id] || "0"}</span>
                                    {locked && <span className="mt-1 block text-[10px] text-amber-700">{!pool || pool.stock === null ? "Stock unverified" : pool.stock <= 0n ? "No available stock" : "Requires reconciliation"}</span>}
                                  </div>
                                );
                              })}
                            </div>
                          </td>
                          </Fragment>
                        );
                      })}
                      <td className={`sticky right-0 z-[1] w-[130px] min-w-[130px] border border-border bg-background p-3 text-right font-semibold ${remaining !== null && remaining < 0n ? "text-destructive" : ""}`}>
                        <span className="block">{quantityText(allocated)} / {quantityText(orderQty)}</span>
                        <span className="block text-[10px] font-normal text-muted-foreground">{remaining === null ? "Available unknown" : remaining < 0n ? "Over available" : `${quantityText(remaining)} left`}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </DraggableTableScroll>
        </section>
          ))}
        </div>
      </div>
    </div>
  );
}

function ReviewView({
  snapshot,
  draft,
  saved,
  dirty,
  saving,
  onSave,
  onDiscard,
  onApprove,
}: {
  snapshot: AllocationSnapshot;
  draft: Draft;
  saved: Draft;
  dirty: number;
  saving: boolean;
  onSave: () => void;
  onDiscard: () => void;
  onApprove: (ids: number[]) => void;
}) {
  const eligible = snapshot.orders.filter((order) =>
    order.lines.some(
      (line) =>
        quantity(draft[line.id] || "0") >= quantity(line.ordered) &&
        quantity(line.ordered) > 0n,
    ),
  );
  return (
    <div className="space-y-5">
      <section className="rounded-xl border">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b p-4">
          <div>
            <h2 className="font-semibold">Allocation changes</h2>
            <p className="text-sm text-muted-foreground">
              {dirty} unsaved line{dirty === 1 ? "" : "s"}. Save before
              approval.
            </p>
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              disabled={!dirty || saving}
              onClick={onDiscard}
            >
              Discard changes
            </Button>
            <Button disabled={!dirty || saving} onClick={onSave}>
              Save allocation plan
            </Button>
          </div>
        </div>
        <div className="divide-y">
          {snapshot.orders
            .flatMap((order) => order.lines.map((line) => ({ order, line })))
            .filter(
              (item) =>
                (draft[item.line.id] || "0") !== (saved[item.line.id] || "0"),
            )
            .map((item) => (
              <div
                key={item.line.id}
                className="grid grid-cols-[1.5fr_1fr_.7fr_.7fr] gap-3 p-3 text-sm"
              >
                <span>
                  {item.line.product}{" "}
                  <small className="block text-muted-foreground">
                    {item.order.number}
                  </small>
                </span>
                <span>{item.order.customer}</span>
                <span>{saved[item.line.id] || "0"}</span>
                <strong>{draft[item.line.id] || "0"}</strong>
              </div>
            ))}
          {!dirty && (
            <p className="p-6 text-center text-sm text-muted-foreground">
              No unsaved changes.
            </p>
          )}
        </div>
      </section>
      <section className="rounded-xl border">
        <div className="flex items-center justify-between border-b p-4">
          <div>
            <h2 className="font-semibold">Orders eligible for consolidation</h2>
            <p className="text-sm text-muted-foreground">
              Eligibility requires at least one fully allocated line. Saved
              allocations do not reserve physical inventory.
            </p>
          </div>
          <Button
            disabled={!eligible.length || dirty > 0 || saving}
            onClick={() => onApprove(eligible.map((order) => order.id))}
          >
            <CheckCheck className="mr-2 h-4 w-4" />
            Approve eligible ({eligible.length})
          </Button>
        </div>
        <div className="divide-y">
          {snapshot.orders.map((order) => (
            <div
              key={order.id}
              className="flex flex-wrap items-center justify-between gap-3 p-3"
            >
              <span>
                <strong>{order.number}</strong>
                <small className="ml-2 text-muted-foreground">
                  {order.customer}
                </small>
              </span>
              <Badge variant="outline">
                {eligible.some((item) => item.id === order.id)
                  ? "Fully allocated line"
                  : "Incomplete"}
              </Badge>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
