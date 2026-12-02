import { SITE_NAME } from "@/lib/brand";
import { BACKUP_RETENTION_TEXT } from "@/lib/retention";

export const metadata = { title: "Privacy policy" };

// Read at request time, so setting CONTACT_EMAIL needs a restart but not a rebuild.
export const dynamic = "force-dynamic";

// Drafted from what the application actually stores and sends (see the data model in docs/02 and
// open question 46 in docs/05). It is not legal advice: have it reviewed, and fill in who operates
// the service and the contact address (CONTACT_EMAIL), before opening the site to the public.
// Keep it in step with the code: if a new kind of data is collected or a new service receives
// data, this page changes in the same commit.
export default function PrivacyPage() {
  const contact = process.env.CONTACT_EMAIL?.trim();
  const reach = contact ? (
    <a href={`mailto:${contact}`}>{contact}</a>
  ) : (
    "the contact details published on this site"
  );

  return (
    <article style={{ maxWidth: 680 }}>
      <h1>Privacy policy</h1>
      <p>
        {SITE_NAME} lets you decorate images and, if you choose, share them in a public gallery. This page explains what
        information we handle, why, who else receives it, and what you can do about it.
      </p>

      <h2>Using the editor without an account</h2>
      <p>
        You can use the editor without signing in. Your image and your edits stay in your own browser (in its local
        storage) and are not sent to us until you choose to save to an account or submit to the gallery. Clearing your
        browser's site data removes them.
      </p>

      <h2>What we collect</h2>
      <ul>
        <li>
          <strong>Account details:</strong> your email address, your display name, and your password. We never store
          your password itself, only a one-way hash of it.
        </li>
        <li>
          <strong>Your work:</strong> images you upload, the projects you save (layout, stamps, text and effects), and
          preview images. Uploaded images are re-encoded on our servers and their embedded metadata (such as camera
          details and location) is removed.
        </li>
        <li>
          <strong>Gallery activity:</strong> submissions with their titles, descriptions and tags, and your likes,
          comments and reports.
        </li>
        <li>
          <strong>Moderation and safety records:</strong> moderators' decisions and the reasons given, an audit log of
          administrative actions, and any suspension of your account.
        </li>
        <li>
          <strong>Sign-in cookie:</strong> one cookie that keeps you signed in. It is needed for the site to work, and
          we don't use advertising or analytics cookies.
        </li>
        <li>
          <strong>Network addresses:</strong> your IP address is used to limit how fast requests can be made (to slow
          down password guessing and spam). It is held only briefly for that purpose and is not stored with your
          account. Our hosting provider's server logs may also record it.
        </li>
      </ul>

      <h2>How we use it</h2>
      <ul>
        <li>To run your account, save your projects, and show your published work.</li>
        <li>To send you email you need: confirming your address and resetting your password. We don't send marketing.</li>
        <li>To review submissions, handle reports, and enforce the content guidelines.</li>
        <li>To keep the service secure and to prevent abuse.</li>
      </ul>

      <h2>Who receives it</h2>
      <ul>
        <li>
          <strong>The public</strong> sees your display name, your approved gallery work, and your comments. Your email
          address is never shown publicly. Pending, rejected and withdrawn submissions and your private projects are
          visible only to you and, for submissions, to moderators.
        </li>
        <li>
          <strong>OpenAI:</strong> when you submit work to the gallery, a copy of the submitted image (reduced in size)
          is sent to OpenAI's moderation service to help moderators notice content that needs a closer look. We don't
          send your name, email address or account details with it. A person still makes every decision. OpenAI
          handles the image under its own terms and privacy policy.
        </li>
        <li>
          <strong>Service providers</strong> that host the site, store images and databases, and deliver our email. They
          process data on our behalf to provide those services.
        </li>
        <li>
          <strong>Authorities</strong>, where the law requires it or where we find content that is illegal, such as
          material that exploits children.
        </li>
      </ul>
      <p>We don't sell your information.</p>

      <h2>How long we keep it</h2>
      <ul>
        <li>Sign-in sessions expire automatically, and expired sessions and used or expired email links are cleared out.</li>
        <li>Your projects and images stay until you delete them or your account is deleted (see below).</li>
        <li>
          When you delete your account, your work and comments are deleted at once. Copies in our backups are removed
          as those backups expire, within {BACKUP_RETENTION_TEXT}.
        </li>
        <li>
          Moderation decisions and the audit log are kept so that we can show what was decided and why. They are not
          deleted when an account is, but after deletion they refer only to the neutral name, not to your email address.
          They may include the title of work that was moderated and the reason given.
        </li>
      </ul>

      <h2>Your choices</h2>
      <ul>
        <li>
          In <strong>Settings</strong> you can change your display name, email address and password.
        </li>
        <li>You can delete your own projects, comments and withdraw pending submissions.</li>
        <li>
          You can delete your account in <strong>Settings</strong>. This signs you out everywhere, removes your email
          address and password, replaces your display name with a neutral one, and permanently deletes your projects,
          uploaded images, gallery submissions (including published work), comments and likes. Other people's comments
          and likes on your work go with it. What we keep is described under "How long we keep it". Reports you made
          about other people's work are also kept, without your identity.
        </li>
        <li>
          To ask what we hold about you, to correct it, or to have something removed, contact {reach}. Depending on where
          you live you may have further rights, including to complain to your local data protection authority.
        </li>
      </ul>

      <h2>Security</h2>
      <p>
        Passwords are hashed, sign-in links are single-use and expire, images you haven't published are only available to
        you, and connections use HTTPS. No system is perfectly secure, so use a strong, unique password.
      </p>

      <h2>Children</h2>
      <p>
        {SITE_NAME} is not intended for children under 13 (or the higher age required where you live), and we don't knowingly
        collect their information. If you believe a child has an account, contact {reach}.
      </p>

      <h2>Changes</h2>
      <p>
        We may update this policy as the service changes. The version on this page is the current one, and we will say so
        here if the changes are significant.
      </p>
    </article>
  );
}
