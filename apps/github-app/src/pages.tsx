/* @jsxImportSource hono/jsx */
import type { Child, FC } from "hono/jsx";
import styles from "./styles.css" with { type: "text" };

/** Turns a page into the text to send. JSX alone gives no doctype, so it is added here. */
export const render = (page: unknown): string => {
  return `<!DOCTYPE html>${page}`;
};

/** The page that posts the manifest to GitHub. It submits itself, and has a button for when scripts are off. */
export const FormPage: FC<{ action: string; manifest: string }> = ({ action, manifest }) => {
  return (
    <Layout title="Create the audit-fix GitHub App">
      <h1>Sending the app to GitHub</h1>
      <p>If nothing happens, press the button.</p>

      <form id="create" method="post" action={action}>
        <input type="hidden" name="manifest" value={manifest} />
        <button type="submit">Create the GitHub App</button>
      </form>

      <script>document.forms.create.submit();</script>
    </Layout>
  );
};

/** The page that ends the flow when it was run on its own: the app's settings, and what to do with them. */
export const SettingsPage: FC<{ settings: string; installUrl: string }> = ({
  settings,
  installUrl
}) => {
  return (
    <Layout title="The GitHub App was created">
      <h1>The GitHub App was created</h1>
      <p>
        Save this as <code>settings.json</code> in <code>apps/worker</code>, run{" "}
        <code>bunx wrangler secret bulk settings.json</code>, then delete the file.
      </p>

      <pre>{settings}</pre>

      <p>GitHub shows the private key only once, so this page cannot be opened again.</p>
      <p>
        Then <a href={installUrl}>install the app</a> on the repos it should look after.
      </p>
    </Layout>
  );
};

/** A page that says one thing. */
export const MessagePage: FC<{ title: string; text: string }> = ({ title, text }) => {
  return (
    <Layout title={title}>
      <h1>{title}</h1>
      <p>{text}</p>
    </Layout>
  );
};

const Layout: FC<{ title: string; children?: Child }> = ({ title, children }) => {
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title}</title>
        <style dangerouslySetInnerHTML={{ __html: styles }} />
      </head>

      <body>
        <main>{children}</main>
      </body>
    </html>
  );
};
