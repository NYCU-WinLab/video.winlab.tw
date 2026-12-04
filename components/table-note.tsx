import { TableCell, TableHead, TableRow } from "@/components/ui/table";

/** One muted row spanning the table, for an empty list. */
export function TableEmpty({
  colSpan,
  children,
}: {
  colSpan: number;
  children: React.ReactNode;
}) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell
        colSpan={colSpan}
        className="py-12 text-center text-muted-foreground"
      >
        {children}
      </TableCell>
    </TableRow>
  );
}

/** The trailing actions column: as narrow as its buttons, aligned right. */
export function TableActionsHead(
  props: React.ComponentProps<typeof TableHead>,
) {
  return <TableHead className="w-0 text-right" {...props} />;
}

export function TableActionsCell(
  props: React.ComponentProps<typeof TableCell>,
) {
  return <TableCell className="w-0 text-right whitespace-nowrap" {...props} />;
}
