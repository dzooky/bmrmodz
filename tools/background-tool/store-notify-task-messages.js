'use strict';

// Localized task notification templates for automatic MGU Store updates.
// The wording reuses the existing MGU Store Notify app catalogs for the same
// user-visible texts; the Slovak restart notice uses the requested exact text.
// Language selection and existing update-count plural behavior stay unchanged.

const MAX_MESSAGE_CHARS = 90;

const KEYS = Object.freeze({
    installing: 'Installing: {app_name}',
    installingApp: 'Installing app: {app_name}',
    installingTool: 'Installing tool: {app_name}',
    completed: 'All apps and tools have been installed successfully.',
    restartRequired: 'An MGU restart is required.',
    restartWaitingP: 'Restart pending: shift to P.',
    restarting: 'MGU is restarting.',
    error: 'An error occurred while installing updates.'
});

const TRANSLATIONS = {
  "cs": {
    "Installing: {app_name}": "Instaluje se: {app_name}",
    "Installing app: {app_name}": "Instaluje se aplikace: {app_name}",
    "Installing tool: {app_name}": "Instaluje se nástroj: {app_name}",
    "All apps and tools have been installed successfully.": "Všechny aplikace a nástroje byly úspěšně nainstalovány.",
    "An MGU restart is required.": "Je nutný restart MGU.",
    "Restart pending: shift to P.": "Čeká se na zařazení P pro restart MGU.",
    "MGU is restarting.": "Probíhá restart MGU.",
    "An error occurred while installing updates.": "Při instalaci aktualizací došlo k chybě.",
  },
  "da": {
    "Installing: {app_name}": "Installerer: {app_name}",
    "Installing app: {app_name}": "Installerer app: {app_name}",
    "Installing tool: {app_name}": "Installerer værktøj: {app_name}",
    "All apps and tools have been installed successfully.": "Alle apps og værktøjer blev installeret.",
    "An MGU restart is required.": "MGU skal genstartes.",
    "Restart pending: shift to P.": "Genstart afventer: skift til P.",
    "MGU is restarting.": "MGU genstarter.",
    "An error occurred while installing updates.": "Der opstod en fejl under installation af opdateringer.",
  },
  "de": {
    "Installing: {app_name}": "Installation: {app_name}",
    "Installing app: {app_name}": "App wird installiert: {app_name}",
    "Installing tool: {app_name}": "Tool wird installiert: {app_name}",
    "All apps and tools have been installed successfully.": "Alle Apps und Tools wurden erfolgreich installiert.",
    "An MGU restart is required.": "Ein MGU-Neustart ist erforderlich.",
    "Restart pending: shift to P.": "Neustart ausstehend: auf P schalten.",
    "MGU is restarting.": "MGU wird neu gestartet.",
    "An error occurred while installing updates.": "Bei der Installation von Updates ist ein Fehler aufgetreten.",
  },
  "el": {
    "Installing: {app_name}": "Εγκατάσταση: {app_name}",
    "Installing app: {app_name}": "Εγκατάσταση εφαρμογής: {app_name}",
    "Installing tool: {app_name}": "Εγκατάσταση εργαλείου: {app_name}",
    "All apps and tools have been installed successfully.": "Όλες οι εφαρμογές και τα εργαλεία εγκαταστάθηκαν με επιτυχία.",
    "An MGU restart is required.": "Απαιτείται επανεκκίνηση MGU.",
    "Restart pending: shift to P.": "Εκκρεμεί επανεκκίνηση: επιλέξτε P.",
    "MGU is restarting.": "Το MGU επανεκκινείται.",
    "An error occurred while installing updates.": "Παρουσιάστηκε σφάλμα κατά την εγκατάσταση ενημερώσεων.",
  },
  "en": {
    "Installing: {app_name}": "Installing: {app_name}",
    "Installing app: {app_name}": "Installing app: {app_name}",
    "Installing tool: {app_name}": "Installing tool: {app_name}",
    "All apps and tools have been installed successfully.": "All apps and tools have been installed successfully.",
    "An MGU restart is required.": "An MGU restart is required.",
    "Restart pending: shift to P.": "Restart pending: shift to P.",
    "MGU is restarting.": "MGU is restarting.",
    "An error occurred while installing updates.": "An error occurred while installing updates.",
  },
  "es": {
    "Installing: {app_name}": "Instalando: {app_name}",
    "Installing app: {app_name}": "Instalando aplicación: {app_name}",
    "Installing tool: {app_name}": "Instalando herramienta: {app_name}",
    "All apps and tools have been installed successfully.": "Todas las apps y herramientas se instalaron correctamente.",
    "An MGU restart is required.": "Es necesario reiniciar el MGU.",
    "Restart pending: shift to P.": "Reinicio pendiente: seleccione P.",
    "MGU is restarting.": "El MGU se está reiniciando.",
    "An error occurred while installing updates.": "Se produjo un error al instalar las actualizaciones.",
  },
  "fi": {
    "Installing: {app_name}": "Asennetaan: {app_name}",
    "Installing app: {app_name}": "Asennetaan sovellus: {app_name}",
    "Installing tool: {app_name}": "Asennetaan työkalu: {app_name}",
    "All apps and tools have been installed successfully.": "Kaikki sovellukset ja työkalut asennettiin onnistuneesti.",
    "An MGU restart is required.": "MGU on käynnistettävä uudelleen.",
    "Restart pending: shift to P.": "Uudelleenkäynnistys odottaa: valitse P.",
    "MGU is restarting.": "MGU käynnistyy uudelleen.",
    "An error occurred while installing updates.": "Päivitysten asennuksessa tapahtui virhe.",
  },
  "fr": {
    "Installing: {app_name}": "Installation : {app_name}",
    "Installing app: {app_name}": "Installation de l'application : {app_name}",
    "Installing tool: {app_name}": "Installation de l'outil : {app_name}",
    "All apps and tools have been installed successfully.": "Toutes les apps et outils ont été installés avec succès.",
    "An MGU restart is required.": "Un redémarrage du MGU est requis.",
    "Restart pending: shift to P.": "Redémarrage en attente : passez en P.",
    "MGU is restarting.": "Le MGU redémarre.",
    "An error occurred while installing updates.": "Une erreur s'est produite lors de l'installation des mises à jour.",
  },
  "hu": {
    "Installing: {app_name}": "Telepítés: {app_name}",
    "Installing app: {app_name}": "Alkalmazás telepítése: {app_name}",
    "Installing tool: {app_name}": "Eszköz telepítése: {app_name}",
    "All apps and tools have been installed successfully.": "Minden alkalmazás és eszköz sikeresen telepítve.",
    "An MGU restart is required.": "Az MGU újraindítása szükséges.",
    "Restart pending: shift to P.": "Újraindítás függőben: kapcsoljon P állásba.",
    "MGU is restarting.": "Az MGU újraindítása folyamatban van.",
    "An error occurred while installing updates.": "Hiba történt a frissítések telepítése közben.",
  },
  "it": {
    "Installing: {app_name}": "Installazione: {app_name}",
    "Installing app: {app_name}": "Installazione app: {app_name}",
    "Installing tool: {app_name}": "Installazione strumento: {app_name}",
    "All apps and tools have been installed successfully.": "Tutte le app e gli strumenti sono stati installati correttamente.",
    "An MGU restart is required.": "È necessario riavviare MGU.",
    "Restart pending: shift to P.": "Riavvio in sospeso: inserire P.",
    "MGU is restarting.": "MGU si sta riavviando.",
    "An error occurred while installing updates.": "Errore durante l'installazione degli aggiornamenti.",
  },
  "nb": {
    "Installing: {app_name}": "Installerer: {app_name}",
    "Installing app: {app_name}": "Installerer app: {app_name}",
    "Installing tool: {app_name}": "Installerer verktøy: {app_name}",
    "All apps and tools have been installed successfully.": "Alle apper og verktøy ble installert.",
    "An MGU restart is required.": "MGU må startes på nytt.",
    "Restart pending: shift to P.": "Omstart venter: sett i P.",
    "MGU is restarting.": "MGU starter på nytt.",
    "An error occurred while installing updates.": "Det oppstod en feil under installasjon av oppdateringer.",
  },
  "nl": {
    "Installing: {app_name}": "Installeren: {app_name}",
    "Installing app: {app_name}": "App installeren: {app_name}",
    "Installing tool: {app_name}": "Tool installeren: {app_name}",
    "All apps and tools have been installed successfully.": "Alle apps en tools zijn succesvol geïnstalleerd.",
    "An MGU restart is required.": "MGU moet opnieuw worden gestart.",
    "Restart pending: shift to P.": "Herstart in afwachting: schakel naar P.",
    "MGU is restarting.": "MGU wordt opnieuw gestart.",
    "An error occurred while installing updates.": "Er is een fout opgetreden bij het installeren van updates.",
  },
  "pl": {
    "Installing: {app_name}": "Instalowanie: {app_name}",
    "Installing app: {app_name}": "Instalowanie aplikacji: {app_name}",
    "Installing tool: {app_name}": "Instalowanie narzędzia: {app_name}",
    "All apps and tools have been installed successfully.": "Wszystkie aplikacje i narzędzia zostały pomyślnie zainstalowane.",
    "An MGU restart is required.": "Wymagane jest ponowne uruchomienie MGU.",
    "Restart pending: shift to P.": "Oczekiwanie na ponowny start: ustaw P.",
    "MGU is restarting.": "MGU jest ponownie uruchamiane.",
    "An error occurred while installing updates.": "Wystąpił błąd podczas instalowania aktualizacji.",
  },
  "pt": {
    "Installing: {app_name}": "Instalando: {app_name}",
    "Installing app: {app_name}": "Instalando aplicação: {app_name}",
    "Installing tool: {app_name}": "Instalando ferramenta: {app_name}",
    "All apps and tools have been installed successfully.": "Todas as aplicações e ferramentas foram instaladas com êxito.",
    "An MGU restart is required.": "É necessário reiniciar o MGU.",
    "Restart pending: shift to P.": "Reinício pendente: coloque em P.",
    "MGU is restarting.": "O MGU está a reiniciar.",
    "An error occurred while installing updates.": "Ocorreu um erro ao instalar as atualizações.",
  },
  "ro": {
    "Installing: {app_name}": "Se instalează: {app_name}",
    "Installing app: {app_name}": "Se instalează aplicația: {app_name}",
    "Installing tool: {app_name}": "Se instalează instrumentul: {app_name}",
    "All apps and tools have been installed successfully.": "Toate aplicațiile și uneltele au fost instalate cu succes.",
    "An MGU restart is required.": "Este necesară repornirea MGU.",
    "Restart pending: shift to P.": "Repornire în așteptare: comutați în P.",
    "MGU is restarting.": "MGU se repornește.",
    "An error occurred while installing updates.": "A apărut o eroare la instalarea actualizărilor.",
  },
  "ru": {
    "Installing: {app_name}": "Установка: {app_name}",
    "Installing app: {app_name}": "Установка приложения: {app_name}",
    "Installing tool: {app_name}": "Установка инструмента: {app_name}",
    "All apps and tools have been installed successfully.": "Все приложения и инструменты успешно установлены.",
    "An MGU restart is required.": "Требуется перезагрузка MGU.",
    "Restart pending: shift to P.": "Ожидается перезагрузка: переключите на P.",
    "MGU is restarting.": "Выполняется перезагрузка MGU.",
    "An error occurred while installing updates.": "При установке обновлений произошла ошибка.",
  },
  "sk": {
    "Installing: {app_name}": "Inštaluje sa: {app_name}",
    "Installing app: {app_name}": "Inštaluje sa aplikácia: {app_name}",
    "Installing tool: {app_name}": "Inštaluje sa nástroj: {app_name}",
    "All apps and tools have been installed successfully.": "Všetky aplikácie a nástroje boli úspešne nainštalované.",
    "An MGU restart is required.": "Nutný reštart MGU",
    "Restart pending: shift to P.": "Reštart MGU čaká na zaradenie P.",
    "MGU is restarting.": "Prebieha reštart MGU.",
    "An error occurred while installing updates.": "Pri inštalácii aktualizácií sa vyskytla chyba.",
  },
  "sl": {
    "Installing: {app_name}": "Nameščanje: {app_name}",
    "Installing app: {app_name}": "Nameščanje aplikacije: {app_name}",
    "Installing tool: {app_name}": "Nameščanje orodja: {app_name}",
    "All apps and tools have been installed successfully.": "Vse aplikacije in orodja so bile uspešno nameščene.",
    "An MGU restart is required.": "Potreben je ponovni zagon MGU.",
    "Restart pending: shift to P.": "Ponovni zagon čaka: prestavite v P.",
    "MGU is restarting.": "MGU se ponovno zaganja.",
    "An error occurred while installing updates.": "Pri nameščanju posodobitev je prišlo do napake.",
  },
  "sv": {
    "Installing: {app_name}": "Installerar: {app_name}",
    "Installing app: {app_name}": "Installerar app: {app_name}",
    "Installing tool: {app_name}": "Installerar verktyg: {app_name}",
    "All apps and tools have been installed successfully.": "Alla appar och verktyg installerades.",
    "An MGU restart is required.": "MGU måste startas om.",
    "Restart pending: shift to P.": "Omstart väntar: växla till P.",
    "MGU is restarting.": "MGU startar om.",
    "An error occurred while installing updates.": "Ett fel uppstod vid installation av uppdateringar.",
  },
  "tr": {
    "Installing: {app_name}": "Yükleniyor: {app_name}",
    "Installing app: {app_name}": "Uygulama yükleniyor: {app_name}",
    "Installing tool: {app_name}": "Araç yükleniyor: {app_name}",
    "All apps and tools have been installed successfully.": "Tüm uygulamalar ve araçlar başarıyla yüklendi.",
    "An MGU restart is required.": "MGU yeniden başlatması gerekli.",
    "Restart pending: shift to P.": "Yeniden başlatma bekliyor: P konumuna alın.",
    "MGU is restarting.": "MGU yeniden başlatılıyor.",
    "An error occurred while installing updates.": "Güncellemeler yüklenirken bir hata oluştu.",
  },
  "uk": {
    "Installing: {app_name}": "Встановлення: {app_name}",
    "Installing app: {app_name}": "Встановлення застосунку: {app_name}",
    "Installing tool: {app_name}": "Встановлення інструмента: {app_name}",
    "All apps and tools have been installed successfully.": "Усі застосунки та інструменти успішно встановлено.",
    "An MGU restart is required.": "Потрібне перезавантаження MGU.",
    "Restart pending: shift to P.": "Очікується перезавантаження: перемкніть на P.",
    "MGU is restarting.": "MGU перезавантажується.",
    "An error occurred while installing updates.": "Під час встановлення оновлень сталася помилка.",
  },
  "zh-CN": {
    "Installing: {app_name}": "正在安装：{app_name}",
    "Installing app: {app_name}": "正在安装应用：{app_name}",
    "Installing tool: {app_name}": "正在安装工具：{app_name}",
    "All apps and tools have been installed successfully.": "Όλες οι εφαρμογές και τα εργαλεία εγκαταστάθηκαν με επιτυχία.",
    "An MGU restart is required.": "Απαιτείται επανεκκίνηση MGU.",
    "Restart pending: shift to P.": "等待重新启动：请挂入 P 挡。",
    "MGU is restarting.": "Το MGU επανεκκινείται.",
    "An error occurred while installing updates.": "Παρουσιάστηκε σφάλμα κατά την εγκατάσταση ενημερώσεων."
  }

};

function truncateMessage(text, max) {
    const limit = Number.isInteger(max) && max > 3 ? max : MAX_MESSAGE_CHARS;
    const chars = Array.from(String(text));
    if (chars.length <= limit) return String(text);
    return chars.slice(0, limit - 3).join('').replace(/\s+$/, '') + '...';
}

function template(kind, language) {
    const key = KEYS[kind];
    if (!key) throw Error('Unknown task message: ' + kind);
    const lang = language && Object.prototype.hasOwnProperty.call(TRANSLATIONS, language) ? language : 'en';
    const catalog = TRANSLATIONS[lang] || TRANSLATIONS.en;
    return catalog[key] || TRANSLATIONS.en[key] || key;
}

function formatTaskMessage(kind, values, language) {
    const data = values || {};
    const text = template(kind, language).replace(/\{([a-z_]+)\}/g, (match, name) =>
        Object.prototype.hasOwnProperty.call(data, name) ? String(data[name]) : match);
    return truncateMessage(text, MAX_MESSAGE_CHARS);
}

module.exports = { MAX_MESSAGE_CHARS, KEYS, TRANSLATIONS, truncateMessage, template, formatTaskMessage };
