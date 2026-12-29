use std::sync::{Arc, Mutex};
use tauri::{
    plugin::{Builder, TauriPlugin},
    Manager, Runtime,
};

pub use models::*;

#[cfg(desktop)]
mod desktop;
#[cfg(mobile)]
mod mobile;

mod commands;
mod cover_screen;
mod error;
mod models;
mod platform;

pub use error::{Error, Result};

use std::path::PathBuf;
use tauri::AppHandle;

#[cfg(desktop)]
use desktop::NativeBridge;
#[cfg(mobile)]
use mobile::NativeBridge;

/// Extensions to [`tauri::App`], [`tauri::AppHandle`] and [`tauri::Window`] to access the native-bridge APIs.
pub trait NativeBridgeExt<R: Runtime> {
    fn native_bridge(&self) -> &NativeBridge<R>;
}

impl<R: Runtime, T: Manager<R>> crate::NativeBridgeExt<R> for T {
    fn native_bridge(&self) -> &NativeBridge<R> {
        self.state::<NativeBridge<R>>().inner()
    }
}

type DirectoryCallback<R> = Box<dyn Fn(&AppHandle<R>, &PathBuf) + Send + Sync>;

pub struct DirectoryCallbackState<R: Runtime> {
    pub callback: Arc<Mutex<Option<DirectoryCallback<R>>>>,
}

impl<R: Runtime> Default for DirectoryCallbackState<R> {
    fn default() -> Self {
        Self {
            callback: Arc::new(Mutex::new(None)),
        }
    }
}

/// Initializes the plugin.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    // The app calls this before UIApplicationMain, while iOS still takes it.
    #[cfg(target_os = "ios")]
    unsafe {
        mobile::register_background_refresh()
    };
    let builder = Builder::new("native-bridge");
    #[cfg(desktop)]
    let builder = builder.on_page_load(|webview, _| desktop::remove_page_covers(webview));
    builder
        .invoke_handler(tauri::generate_handler![
            commands::auth_with_safari,
            commands::auth_with_custom_tab,
            commands::copy_uri_to_path,
            commands::render_pdf_cover,
            commands::save_image_to_gallery,
            commands::use_background_audio,
            commands::install_package,
            commands::set_system_ui_visibility,
            commands::get_status_bar_height,
            commands::get_sys_fonts_list,
            commands::intercept_keys,
            commands::lock_screen_orientation,
            commands::iap_is_available,
            commands::iap_initialize,
            commands::iap_fetch_products,
            commands::iap_purchase_product,
            commands::iap_restore_purchases,
            commands::get_system_color_scheme,
            commands::get_safe_area_insets,
            commands::get_screen_brightness,
            commands::set_screen_brightness,
            commands::set_screen_wake_lock,
            commands::has_ambient_light_sensor,
            commands::start_ambient_light_updates,
            commands::stop_ambient_light_updates,
            commands::get_external_sdcard_path,
            commands::open_external_url,
            commands::show_lookup_popover,
            commands::get_lookup_apps,
            commands::set_lookup_app,
            commands::anki_status,
            commands::anki_request_permission,
            commands::anki_list_decks,
            commands::anki_list_note_types,
            commands::anki_read_deck,
            commands::anki_add_notes,
            commands::anki_update_tags,
            commands::anki_note_type,
            commands::anki_upgrade_note_type,
            commands::anki_set_entries,
            commands::select_directory,
            commands::show_file_picker,
            commands::get_storefront_region_code,
            commands::request_manage_storage_permission,
            commands::set_sync_passphrase,
            commands::get_sync_passphrase,
            commands::clear_sync_passphrase,
            commands::is_sync_keychain_available,
            commands::set_secure_item,
            commands::get_secure_item,
            commands::clear_secure_item,
            commands::refresh_eink_screen,
            commands::is_eink_refresh_supported,
            commands::update_bookshelf_widget,
            commands::get_bookshelf_widget_instances,
            commands::set_bookshelf_widget_catalog,
            commands::query_pen_capabilities,
            commands::start_raw_drawing,
            commands::stop_raw_drawing,
            commands::update_reading_widget,
            commands::get_reading_widget_instances,
            commands::set_reading_widget_catalog,
            cover_screen::get_cover_screen_status,
            cover_screen::set_cover_screen_book,
            cover_screen::start_cover_screen,
            cover_screen::stop_cover_screen,
            commands::capture_webview_region,
            commands::paper_curl,
            commands::cover_webview_region,
            commands::uncover_webview_region,
            commands::set_selection_suppressed,
            commands::set_multicast_lock,
            commands::read_share_clip_html,
            commands::icloud_container_status,
            commands::icloud_ensure_downloaded,
            commands::on_device_llm_status,
            commands::on_device_llm_generate,
            commands::on_device_llm_cancel,
        ])
        .setup(|app, api| {
            #[cfg(mobile)]
            let native_bridge = mobile::init(app, api)?;
            #[cfg(desktop)]
            let native_bridge = desktop::init(app, api)?;
            app.manage(native_bridge);
            app.manage(DirectoryCallbackState::<R>::default());
            Ok(())
        })
        .build()
}

pub fn register_select_directory_callback<R: Runtime>(
    app: &AppHandle<R>,
    callback: impl Fn(&AppHandle<R>, &PathBuf) + Send + Sync + 'static,
) {
    if let Some(state) = app.try_state::<DirectoryCallbackState<R>>() {
        let mut cb = state.callback.lock().unwrap();
        *cb = Some(Box::new(callback));
    }
}
