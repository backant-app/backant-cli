import { Command } from "commander";
import {
  addTargetOptions,
  type ConnectionOptions,
  getConnectionTarget,
} from "../utils/connection.js";
import {
  listAccounts,
  logoutAccount,
  renameAccount,
  switchActiveAccount,
} from "../utils/accounts-store.js";

function optionalTarget(options: ConnectionOptions) {
  if (options.local || options.staging || options.url?.trim()) {
    return getConnectionTarget(options);
  }
  return undefined;
}

export const accountsCommand = new Command("accounts").description(
  "Manage signed-in Backant accounts (multi-account list, switch, rename, logout)"
);

accountsCommand.addCommand(
  addTargetOptions(
    new Command("list")
      .description("List saved Backant accounts across targets")
      .option("--json", "Output structured JSON")
  ).action((options: ConnectionOptions & { json?: boolean }) => {
    const target = optionalTarget(options);
    const accounts = listAccounts(target);

    if (options.json) {
      console.log(JSON.stringify({ accounts }, null, 2));
      return;
    }

    if (accounts.length === 0) {
      console.log("No saved Backant accounts. Run `backant login` to sign in.");
      return;
    }

    console.log("Backant Accounts:\n");
    for (const acc of accounts) {
      const marker = acc.isActive ? "●" : "○";
      const activeTag = acc.isActive ? " [active]" : "";
      console.log(
        `${marker} ${acc.label}${activeTag} — ${acc.email || acc.userId || acc.id}`
      );
      console.log(`  Target:  ${acc.targetLabel} (${acc.apiUrl})`);
      console.log(`  ID:      ${acc.id} · Storage: ${acc.storage}`);
      console.log("");
    }
  })
);

accountsCommand.addCommand(
  addTargetOptions(
    new Command("switch")
      .description("Switch the active Backant account for a target")
      .argument("<account>", "Account ID, label (e.g. Work), or email")
      .option("--json", "Output structured JSON")
  ).action((account: string, options: ConnectionOptions & { json?: boolean }) => {
    try {
      const switched = switchActiveAccount(account, optionalTarget(options));
      if (options.json) {
        console.log(JSON.stringify({ success: true, account: switched }, null, 2));
        return;
      }
      console.log(
        `✔ Active account for ${switched.target} switched to "${switched.label}" (${switched.email || switched.id})`
      );
    } catch (error: any) {
      if (options.json) {
        console.log(JSON.stringify({ success: false, error: error.message }));
      } else {
        console.error(`✖ ${error.message}`);
      }
      process.exit(1);
    }
  })
);

accountsCommand.addCommand(
  new Command("rename")
    .description("Rename a saved account label (e.g. Personal, Work, Client A)")
    .argument("<account>", "Account ID, current label, or email")
    .argument("<newLabel>", "New human-friendly label")
    .option("--json", "Output structured JSON")
    .action((account: string, newLabel: string, options: { json?: boolean }) => {
      try {
        const updated = renameAccount(account, newLabel);
        if (options.json) {
          console.log(JSON.stringify({ success: true, account: updated }, null, 2));
          return;
        }
        console.log(`✔ Renamed account ${updated.id} to "${updated.label}"`);
      } catch (error: any) {
        if (options.json) {
          console.log(JSON.stringify({ success: false, error: error.message }));
        } else {
          console.error(`✖ ${error.message}`);
        }
        process.exit(1);
      }
    })
);

accountsCommand.addCommand(
  addTargetOptions(
    new Command("logout")
      .description("Sign out of a specific account and revoke its server session")
      .argument("<account>", "Account ID, label, or email")
      .option("--json", "Output structured JSON")
  ).action(
    async (account: string, options: ConnectionOptions & { json?: boolean }) => {
      try {
        const removed = await logoutAccount(account, optionalTarget(options));
        if (options.json) {
          console.log(JSON.stringify({ success: true, removed }, null, 2));
          return;
        }
        console.log(
          `✔ Signed out of "${removed.label}" (${removed.email || removed.id}) on ${removed.target}`
        );
      } catch (error: any) {
        if (options.json) {
          console.log(JSON.stringify({ success: false, error: error.message }));
        } else {
          console.error(`✖ ${error.message}`);
        }
        process.exit(1);
      }
    }
  )
);
