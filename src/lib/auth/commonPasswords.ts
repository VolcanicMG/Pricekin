// H3 bundled common-password list (lowercase). Only ≥12-char entries matter: shorter ones already fail length.
const LITERAL = `
123456789012 1234567890123 12345678901234 123456789123 111111111111 000000000000 123123123123 121212121212
112233445566 123412341234 098765432109 987654321098 147258369147 159753159753 135792468024 012345678901
qwertyuiopas qwertyuiop12 qwertyuiop123 qwertyuiop1234 qwerty123456 qwerty1234567 1qaz2wsx3edc 1q2w3e4r5t6y
1q2w3e4r5t6y7u 1qaz2wsx3edc4rfv zaq12wsxcde3 zaq1zaq1zaq1 asdfghjkl123 asdfghjkl1234 zxcvbnm12345 qazwsxedcrfv
qazwsxedc123 asdfasdfasdf qwerqwerqwer abcd1234abcd abcdefghijkl abcdefghijkl1 abcdefg12345 abc123abc123
aaaaaaaaaaaa password1234 password12345 password123456 password123! password1234! passwordpassword
passw0rd1234 p@ssw0rd1234 p@ssword1234 p@ssw0rd123! mypassword123 mypassword1234 mypassword12 newpassword1
newpassword123 changeme1234 changeme123! letmein12345 letmein123456 welcome12345 welcome123456 welcome2024!
welcome2025! iloveyou1234 iloveyou12345 iloveyou123! trustno11234 monkey123456 dragon123456 football1234
football12345 baseball1234 basketball12 basketball123 superman1234 batman123456 starwars1234 sunshine1234
princess1234 shadow123456 master123456 michael12345 jennifer1234 jordan23jordan23 charlie12345 thomas123456
whatever1234 freedom12345 computer1234 internet1234 administrator admin1234567 administrator1 admin@123456
rootpassword rootroot1234 secret123456 supersecret1 supersecret123 iamthebest12 qwerty!@#$%^ !@#$%^&*()_+
1234qwerasdf 1234qwerasdfzxcv q1w2e3r4t5y6 a1b2c3d4e5f6 a1s2d3f4g5h6 1a2b3c4d5e6f correcthorsebatterystaple
correcthorse thisismypassword letmeinplease opensesame123 youshallnotpass helloworld123 helloworld1234
hellohello12 loveyouforever iloveyoubaby ihateyou1234 fuckyou12345 fuckyoufuckyou nopassword12 trustnoone123
`;

const WORDS = `password passw0rd p@ssw0rd p@ssword welcome letmein iloveyou monkey dragon football baseball soccer hockey
superman batman spiderman starwars sunshine princess shadow master michael jennifer jessica ashley charlie thomas
whatever freedom computer internet admin administrator qwerty qwertyuiop asdfgh asdfghjkl zxcvbnm trustno1 secret
summer winter spring autumn christmas birthday family forever lovely angel flower chocolate pokemon minecraft
fortnite liverpool chelsea arsenal manchester yankees cowboys steelers eagles lakers mustang ferrari pricekin
wishlist shopping amazon google facebook samsung iphone microsoft windows apple banana orange pepper cookie
cheese pizza killer hunter ranger tigger buster maggie ginger daniel andrew joshua matthew robert william`;

const SUFFIXES = ['', '1', '12', '123', '1234', '12345', '123456', '!', '1!', '123!', '1234!', '01', '69', '007', '2020', '2021', '2022', '2023', '2024', '2025', '2026', '@123', '#1'];

const words = WORDS.split(/\s+/).filter(Boolean);
const combos = words.flatMap((w) => SUFFIXES.flatMap((s) => [w + s, w + w + s]));

/** Lowercase common passwords of at least 12 characters. */
export const COMMON_PASSWORDS: ReadonlySet<string> = new Set(
  [...LITERAL.split(/\s+/), ...combos].map((p) => p.toLowerCase()).filter((p) => p.length >= 12),
);
