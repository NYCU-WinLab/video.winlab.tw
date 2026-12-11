"use client";

import Link from "next/link";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";

// The account menu: the account page, then sign out.
export function AccountMenu({
  signOutAction,
}: {
  signOutAction: () => Promise<void>;
}) {
  return (
    <>
      <DropdownMenuItem render={<Link href="/account" />}>
        Account
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => signOutAction()}>
        Sign out
      </DropdownMenuItem>
    </>
  );
}
