/** Made-up people for trying the app. Shown on the sign-in page only when sample sign-in is on. */
export const SAMPLE_WORKSPACES = [
  { name: "Buckeye Home Network", slug: "buckeye", note: "Home repair through three partner agencies", people: [
    ["Dana Whitfield", "dana@buckeye.example", "admin", null], ["Marcus Bell", "marcus@buckeye.example", "finance", null], ["Morgan Ellery", "morgan@buckeye.example", "viewer", null],
    ["Priya Raman", "priya@lakeshore.example", "partner_manager", 0], ["Luis Ortega", "luis@lakeshore.example", "partner_staff", 0], ["Robin Achebe", "robin@lakeshore.example", "inspector", 0], ["Casey Brandt", "casey@lakeshore.example", "contractor", 0],
    ["Helen Moss", "helen@maumee.example", "partner_manager", 1], ["Andre Pickett", "andre@maumee.example", "partner_staff", 1], ["Sam Okafor", "sam@maumee.example", "inspector", 1], ["Jo Lindqvist", "jo@maumee.example", "contractor", 1],
    ["Theo Marchetti", "theo@steelvalley.example", "partner_manager", 2], ["Nina Kowalski", "nina@steelvalley.example", "partner_staff", 2], ["Kim Sato", "kim@steelvalley.example", "inspector", 2], ["Reese Dalton", "reese@steelvalley.example", "contractor", 2],
  ] },
  { name: "Harbor Community Services", slug: "harbor", note: "Emergency assistance and workforce training in one organization", people: [
    ["Alana Brooks", "alana@harbor.example", "admin", null], ["Jerome Tate", "jerome@harbor.example", "supervisor", null], ["Mina Castillo", "mina@harbor.example", "caseworker", null], ["Owen Frye", "owen@harbor.example", "finance", null], ["Tess Novak", "tess@harbor.example", "instructor", null], ["Gail Winters", "gail@harbor.example", "viewer", null],
  ] },
  { name: "Grace Street Outreach", slug: "grace", note: "A church outreach team: households on one side, volunteers on the other", people: [
    ["Ruth Caldwell", "ruth@gracestreet.example", "admin", null], ["Ben Ashworth", "ben@gracestreet.example", "caseworker", null], ["Nora Ellis", "nora@gracestreet.example", "coordinator", null], ["Lily Tran", "lily@gracestreet.example", "volunteer", null], ["Omar Haddad", "omar@gracestreet.example", "volunteer", null],
  ] },
] as const satisfies { name: string; slug: string; note: string; people: readonly (readonly [string, string, string, number | null])[] }[];
export const SAMPLE_OPERATOR = ["Pat Lindgren", "pat@platform.example"] as const;
