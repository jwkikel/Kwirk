export const metadata = { title: "Content guidelines · MegaFlair" };

// Placeholder policy text: it sets out sensible baseline rules so the submit flow has something
// real to link to, but it has not been reviewed. Have it reviewed (and extended for copyright
// and takedown handling) before opening the gallery to the public.
export default function GuidelinesPage() {
  return (
    <article style={{ maxWidth: 680 }}>
      <h1>Content guidelines</h1>
      <p>
        The gallery is for creative work that anyone can enjoy. Every submission is reviewed by a person before it
        appears. Please read these rules before you submit.
      </p>

      <h2>What you can submit</h2>
      <ul>
        <li>Images you made, or that you have the right to share.</li>
        <li>Edited photos and artwork that use our stamps and effects.</li>
      </ul>

      <h2>What we don't accept</h2>
      <ul>
        <li>Sexually explicit content, graphic violence, or content that exploits or endangers children.</li>
        <li>Harassment, hate, or content that targets people for who they are.</li>
        <li>Images of private people shared without their consent, or that reveal personal information.</li>
        <li>Work you don't have the right to share, including other people's copyrighted images.</li>
        <li>Spam, advertising, scams, or misleading content.</li>
      </ul>

      <h2>How review works</h2>
      <p>
        New submissions are marked <strong>Pending review</strong> and are visible only to you and our moderators. If
        a submission is rejected you will see the reason, and you can edit the project and submit it again. You can
        withdraw a submission at any time before it is decided.
      </p>

      <h2>After publication</h2>
      <p>
        We may unpublish work that breaks these rules or that is reported and found to be a problem. If you believe
        your work is yours and was unpublished in error, you can resubmit it with an explanation in the description.
      </p>
    </article>
  );
}
