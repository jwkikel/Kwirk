import { SITE_NAME } from "@/lib/brand";
import { BACKUP_RETENTION_TEXT } from "@/lib/retention";

export const metadata = { title: "Content guidelines" };

// Read at request time, so setting CONTACT_EMAIL needs a restart but not a rebuild.
export const dynamic = "force-dynamic";

// Drafted policy text. It describes what the product actually does (review, reports, comments,
// suspensions) and sets baseline rules, but it is not legal advice: have a lawyer review it, in
// particular the copyright and takedown section, before opening the gallery to the public.
// Set CONTACT_EMAIL to the address that should receive copyright and other formal notices.
export default function GuidelinesPage() {
  const contact = process.env.CONTACT_EMAIL?.trim();

  return (
    <article style={{ maxWidth: 680 }}>
      <h1>Content guidelines</h1>
      <p>
        The gallery is for creative work that anyone can enjoy. Every submission is reviewed by a person before it
        appears. By submitting work, or by commenting, you agree to these rules.
      </p>

      <h2>What you can submit</h2>
      <ul>
        <li>Images you made, or that you have the right to share publicly.</li>
        <li>Photos and artwork you edited with our stamps, text and effects.</li>
        <li>Work that is suitable for a general audience.</li>
      </ul>

      <h2>What we don't accept</h2>
      <ul>
        <li>
          Sexual content, nudity, or anything that sexualises or endangers children. Content involving children in this
          way is removed at once and may be reported to the authorities.
        </li>
        <li>Graphic violence, gore, or content that promotes self-harm.</li>
        <li>Harassment, hate, or content that attacks or demeans people for who they are.</li>
        <li>Images of people shared without their consent, or that reveal private or identifying information.</li>
        <li>Work you don't have the right to share, including other people's copyrighted images.</li>
        <li>Spam, advertising, scams, impersonation, or misleading content.</li>
        <li>Anything illegal where we operate, or that encourages others to break the law.</li>
      </ul>

      <h2>Your work and your rights</h2>
      <p>
        You keep the ownership of what you make. When you submit work to the gallery you give us permission to display
        it on {SITE_NAME}, to show it in thumbnails and previews, and to store the copies needed to run the service. That
        permission ends when your work is removed from the gallery, apart from copies in backups, which expire within {BACKUP_RETENTION_TEXT}.
        Other people can view your published work, and {SITE_NAME} has no feature for remixing it. Anyone who can see an
        image can still save a copy, so don't publish anything you aren't comfortable having seen.
      </p>
      <p>
        You are responsible for what you submit. Only submit work that is yours, or that you have clear permission to
        use. A stamp or effect from {SITE_NAME} does not give you rights to the photo underneath it.
      </p>

      <h2>How review works</h2>
      <p>
        New submissions are marked <strong>Pending review</strong> and are visible only to you and our moderators. We
        may use automated screening to help moderators notice content that needs a closer look. It only flags work for
        a person to check, and it never approves or rejects anything by itself. If a submission is rejected you will
        see the reason, and you can edit the project and submit it again. You can withdraw a submission at any time
        before it is decided.
      </p>
      <p>
        You can't approve or reject your own work, and moderators can't either. Every decision is recorded.
      </p>

      <h2>Comments, likes and reports</h2>
      <ul>
        <li>Comments are plain text. Be civil. Disagree with the work, not the person.</li>
        <li>Don't post links, personal information about others, spam, or repeated off-topic messages.</li>
        <li>
          If you see work or a comment that breaks these rules, use its <strong>Report</strong> button. A moderator
          will look at it. Please don't use reports to settle personal disputes.
        </li>
        <li>Removed comments leave a note saying they were removed, but the text is not kept visible.</li>
      </ul>

      <h2>After publication</h2>
      <p>
        We may unpublish work that breaks these rules, or that is reported and found to be a problem, and we will tell
        you why. If you believe your work is yours and was unpublished in error, you can submit it again with an
        explanation in the description.
      </p>

      <h2>Copyright and takedowns</h2>
      <p>
        If you believe work on {SITE_NAME} infringes your copyright, tell us. Use the <strong>Report</strong> button on
        the work and choose copyright
        {contact ? (
          <>
            , or write to <a href={`mailto:${contact}`}>{contact}</a>
          </>
        ) : null}
        . Include a link to the work, what you own and how we can reach you, and a statement that you are the owner or
        act for the owner. We will review the notice and may remove the work while we do.
      </p>
      <p>
        If your work is removed and you believe that was a mistake, you can reply with your reasons
        {contact ? (
          <>
            {" "}
            at <a href={`mailto:${contact}`}>{contact}</a>
          </>
        ) : null}
        , and we will look at it again. People who repeatedly submit work they don't have the right to share may lose
        access to the gallery.
      </p>

      <h2>When these rules are broken</h2>
      <p>
        Depending on how serious or how repeated the problem is, we may remove the content, restrict what an account
        can do, or suspend it. You will be told when your account is suspended. Illegal content may be reported to the
        authorities.
      </p>

      <h2>Changes</h2>
      <p>We may update these guidelines. The version on this page is the current one.</p>
    </article>
  );
}
