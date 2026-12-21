// Pas de console Windows derrière l'appli
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() { clipz_lib::run() }
