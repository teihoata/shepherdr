// A plain-text ask for the person's hands (service/screens.ts plainTextHands): sign in, a captcha, a 2FA/one-time
// code or a payment raises the Take over card while a screen is open. Normal coding talk about login/auth stays out.
import { expect, test } from "bun:test";
import { plainTextHands } from "./screens.ts";

const hits: [string, string][] = [
  ["Please sign in to Stripe in the browser so I can continue.", "Sign in"],
  ["Can you sign in to the dashboard?", "Sign in"],
  ["Log in to the shop and I'll take it from there.", "Sign in"],
  ["Don't forget to sign in to the store.", "Sign in"],
  ["Complete the captcha.", "Solve the captcha"],
  ["Can you solve the CAPTCHA on the checkout page?", "Solve the captcha"],
  ["The page is showing a captcha. Please solve it.", "Solve the captcha"],
  ["Enter the 2FA code.", "Enter the 2FA code"],
  ["Please enter the verification code sent to your phone.", "Enter the verification code"],
  ["I need the one-time code from your authenticator.", "Enter the verification code"],
  ["Complete the payment.", "Complete the payment"],
  ["Please finish the purchase and enter your card details.", "Complete the payment"],
  ["I'm stuck on the payment page. Please finish it.", "Complete the payment"],
  ["Please pay for the order.", "Complete the payment"],
];

const misses = [
  "I fixed the login flow and updated the auth middleware.",
  "The sign-in page now redirects correctly.",
  "I added captcha handling to the registration form.",
  "We should use 2FA for the admin account.",
  "Please update the login page to use OAuth.",
  "Please add 2FA support to the login form.",
  "The payment service uses the Stripe API.",
  "Please review the checkout code.",
  "You don't need to sign in again; the session is saved.",
  "No need to complete the payment; it was already charged.",
  "I entered the 2FA code and signed in.",
  "Here is how it works:\n```\nplease sign in\ncomplete the captcha\n```\nThat's all.",
  "> Please enter the 2FA code\nThat line is from the old docs.",
  "Please paste your STRIPE_API_KEY here so I can continue.",
  "I need a captcha library for the form.",
  "Please enter the verification code input with an id.",
  "Please add sign in with Google.",
  "Please pay attention to the payment error.",
  "All done; nothing else is needed.",
];

test("plain-text asks for sign-in, captcha, codes and payment are caught", () => {
  for (const [text, label] of hits) expect([text, plainTextHands(text)]).toEqual([text, label]);
});

test("coding talk, negations, quotes and code blocks are left alone", () => {
  for (const text of misses) expect([text, plainTextHands(text)]).toEqual([text, null]);
});
