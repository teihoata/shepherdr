// The plus menu is Photos, Files and Give a secret, on a phone or a desktop. A picture on the clipboard goes in the way
// any paste does (long-press the box and Paste, or the keyboard): Shepherdr never reads the clipboard itself.

/** a mouse or trackpad as the main pointer: a desktop (a phone's or tablet's is a finger) */
export const fineOnly = () => typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches
