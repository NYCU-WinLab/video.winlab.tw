"use client";

import { createContext, useContext, useState } from "react";
import { Input } from "@/components/ui/input";

const QueryContext = createContext<{
  query: string;
  setQuery: (q: string) => void;
}>({ query: "", setQuery: () => {} });

/** Shares the search query between the page header and the grid. */
export function LibraryProvider({ children }: { children: React.ReactNode }) {
  const [query, setQuery] = useState("");
  return (
    <QueryContext.Provider value={{ query, setQuery }}>
      {children}
    </QueryContext.Provider>
  );
}

export function useLibraryQuery() {
  return useContext(QueryContext);
}

/** Filters the library as you type; it never leaves the page. */
export function LibraryToolbar({ className }: { className?: string }) {
  const { query, setQuery } = useLibraryQuery();
  return (
    <Input
      type="search"
      aria-label="Search"
      value={query}
      onChange={(e) => setQuery(e.target.value)}
      placeholder="Search"
      className={className}
    />
  );
}
