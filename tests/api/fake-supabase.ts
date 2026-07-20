/**
 * Minimal in-memory stand-in for the Supabase JS client, implementing only the
 * query-builder surface that `telegram-store.ts` uses:
 *
 *   from(table).upsert(row, opts)
 *   from(table).delete().eq(col, val)
 *   from(table).select(cols).eq(col, val).order(col, opts).limit(n)
 *
 * The builder is both chainable and thenable so `await`-ing a terminal call
 * resolves to a `{ data, error }` result, mirroring PostgREST responses.
 */

type Row = Record<string, unknown>;
type Table = Map<string, Row>;

type Result = { data: unknown; error: { message: string } | null };

class FakeQueryBuilder {
  private op: "select" | "upsert" | "insert" | "delete" | null = null;
  private row: Row | null = null;
  private rows: Row[] | null = null;
  private readonly filters: Array<[string, unknown]> = [];
  private readonly lessThanFilters: Array<[string, unknown]> = [];
  private orderBy: { column: string; ascending: boolean } | null = null;
  private limitCount: number | null = null;

  constructor(
    private readonly table: Table,
    private readonly readError: () => string | undefined,
  ) {}

  upsert(row: Row) {
    this.op = "upsert";
    this.row = row;
    return this;
  }

  insert(row: Row | Row[]) {
    this.op = "insert";
    this.rows = Array.isArray(row) ? row : [row];
    return this;
  }

  delete() {
    this.op = "delete";
    return this;
  }

  select() {
    if (!this.op) {
      this.op = "select";
    }
    return this;
  }

  eq(column: string, value: unknown) {
    this.filters.push([column, value]);
    return this;
  }

  lt(column: string, value: unknown) {
    this.lessThanFilters.push([column, value]);
    return this;
  }

  order(column: string, options?: { ascending?: boolean }) {
    this.orderBy = {
      column,
      ascending: options?.ascending ?? true,
    };
    return this;
  }

  limit(count: number) {
    this.limitCount = count;
    return this;
  }

  maybeSingle(): Promise<Result> {
    return Promise.resolve(this.run(true));
  }

  single(): Promise<Result> {
    return Promise.resolve(this.run(true));
  }

  then<TResult1 = Result, TResult2 = never>(
    onFulfilled?: ((value: Result) => TResult1 | PromiseLike<TResult1>) | null,
    onRejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return Promise.resolve(this.run(false)).then(onFulfilled, onRejected);
  }

  private matches(record: Row) {
    return (
      this.filters.every(([column, value]) => record[column] === value) &&
      this.lessThanFilters.every(
        ([column, value]) => String(record[column] ?? "") < String(value),
      )
    );
  }

  private run(single: boolean): Result {
    if (this.op === "select") {
      const message = this.readError();

      if (message) {
        return { data: null, error: { message } };
      }
    }

    if (this.op === "upsert" && this.row) {
      const key = this.resolveKey(this.row);
      const nextRow = { ...this.row };

      this.table.set(key, nextRow);
      return { data: single ? nextRow : null, error: null };
    }

    if (this.op === "insert" && this.rows) {
      const inserted = this.rows.map((row) => {
        const nextRow = { ...row };
        const key = this.resolveKey(nextRow);

        this.table.set(key, nextRow);
        return nextRow;
      });

      return { data: single ? (inserted[0] ?? null) : inserted, error: null };
    }

    if (this.op === "delete") {
      for (const [key, record] of this.table) {
        if (this.matches(record)) {
          this.table.delete(key);
        }
      }
      return { data: null, error: null };
    }

    let rows = [...this.table.values()].filter((record) => this.matches(record));

    if (this.orderBy) {
      const { column, ascending } = this.orderBy;

      rows = [...rows].sort((left, right) => {
        const leftValue = String(left[column] ?? "");
        const rightValue = String(right[column] ?? "");
        const comparison = leftValue.localeCompare(rightValue);

        return ascending ? comparison : -comparison;
      });
    }

    if (this.limitCount !== null) {
      rows = rows.slice(0, this.limitCount);
    }

    return { data: single ? (rows[0] ?? null) : rows, error: null };
  }

  private resolveKey(row: Row) {
    return String(
      row.id ??
        row.conversation_id ??
        row.chat_id ??
        row.call_sid ??
        `${Date.now()}-${this.table.size}`,
    );
  }
}

export type FakeSupabase = {
  client: { from(table: string): FakeQueryBuilder };
  registrations: Table;
  pendingSetups: Table;
  caregiverAlertDeliveries: Table;
  activeCallSessions: Table;
  liveCallEvents: Table;
  readErrors: Map<string, string>;
};

export function createFakeSupabaseClient(): FakeSupabase {
  const tables: Record<string, Table> = {
    telegram_registrations: new Map(),
    telegram_pending_setups: new Map(),
    caregiver_alert_deliveries: new Map(),
    active_call_sessions: new Map(),
    live_call_events: new Map(),
  };
  const readErrors = new Map<string, string>();

  return {
    client: {
      from(table: string) {
        tables[table] ??= new Map();
        return new FakeQueryBuilder(tables[table], () => readErrors.get(table));
      },
    },
    registrations: tables.telegram_registrations,
    pendingSetups: tables.telegram_pending_setups,
    caregiverAlertDeliveries: tables.caregiver_alert_deliveries,
    activeCallSessions: tables.active_call_sessions,
    liveCallEvents: tables.live_call_events,
    readErrors,
  };
}
