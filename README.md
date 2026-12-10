# 🛡️ Twitch Ad Solutions (VAFT Enhanced)

<p align="center">
  <img src="https://img.shields.io/badge/version-3.0.1-blue.svg?style=for-the-badge" alt="Version 3.0.1" />
  <img src="https://img.shields.io/badge/Twitch-AdBlock-9146FF?style=for-the-badge&logo=twitch&logoColor=white" alt="Twitch" />
  <img src="https://img.shields.io/badge/uBlock_Origin-Compatible-800000?style=for-the-badge&logo=ublockorigin&logoColor=white" alt="uBlock Origin" />
  <img src="https://img.shields.io/badge/Violentmonkey-Recommandé-7B1FA2?style=for-the-badge" alt="Violentmonkey recommandé" />
</p>

Contournement des publicités Twitch (**pré-roll et mid-roll**) avec recherche de flux de secours alternatifs et récupération de la lecture après la coupure.

---

## ✨ Fonctionnalités & Avantages

- 🔁 **Flux de secours multi-plateformes** : Essaie des flux web, PlayStation, iOS et Android, puis renouvelle progressivement les sessions qui restent publicitaires. Les segments de pub des flux restants sont mis en sourdine.
- 🎯 **Indicateur discret intégré au lecteur** : Un point lumineux cyan apparaît en haut à gauche de la vidéo pendant le blocage d'une publicité (compatible mode standard, cinéma et plein écran).
- 🔄 **Compatibilité totale** : Fonctionne via **Violentmonkey** (recommandé), **Tampermonkey** ou **uBlock Origin**.
- 🛠️ **Outils de test intégrés** : Commande console pour simuler et vérifier l'efficacité du blocage à tout moment.

---

## 📦 Guide d'installation

### 🐒 Méthode 1 : Avec Violentmonkey (Recommandé)

1. Installez **[Violentmonkey](https://violentmonkey.github.io/get-it/)** sur votre navigateur.
2. Désactivez ou supprimez tout autre script de blocage des pubs Twitch, y compris une autre copie de VAFT.
3. Ouvrez le lien d'installation directe : **[Installer VAFT dans Violentmonkey](https://raw.githubusercontent.com/hydre-lapin/twitch-adblock/main/vaft.user.js)**.
4. Confirmez l'installation dans Violentmonkey.
5. Actualisez votre page Twitch (`F5`).

---

### 🛠️ Méthode 2 : Avec uBlock Origin

> [!TIP]
> Cette méthode s'intègre au moteur de filtrage de uBlock Origin.

1. Ouvrez le **Tableau de bord de uBlock Origin** (icône d'extension > ⚙️ Paramètres).
2. Dans l'onglet **Paramètres**, cochez **« Je suis un utilisateur expérimenté »** puis cliquez sur l'icône d'engrenage (⚙️) qui apparaît à droite.
3. Repérez la ligne `userResourcesLocation` et remplacez sa valeur par :
   ```text
   https://raw.githubusercontent.com/hydre-lapin/twitch-adblock/main/vaft-ublock-origin.js
   ```
4. Cliquez sur **« Appliquer les modifications »** en haut à droite, puis fermez cet onglet.
5. Dans l'onglet **« Mes filtres »** de uBlock Origin, ajoutez la règle suivante :
   ```text
   twitch.tv##+js(twitch-videoad.js)
   ```
6. Cliquez sur **« Appliquer les modifications »** et rafraîchissez votre page Twitch.

### Tampermonkey

Le même lien d'installation directe fonctionne avec **[Tampermonkey](https://www.tampermonkey.net/)**.

---

## 🧪 Tester le fonctionnement

Vous pouvez vérifier que le contournement et l'indicateur visuel fonctionnent directement depuis la console de développement de votre navigateur (`F12` > onglet **Console**) :

- **Simuler une pub pendant 10 secondes :**
  ```js
  simulateAds(1, 10);
  ```
- **Arrêter la simulation :**
  ```js
  simulateAds(0);
  ```

---

## ❓ FAQ & Dépannage

<details>
<summary><b>Le point lumineux apparaît-il en plein écran ?</b></summary>
<br>
Oui ! L'indicateur est dynamiquement attaché au conteneur du lecteur vidéo et s'adapte automatiquement au mode fenêtré, mode cinéma et plein écran natif.
</details>

<details>
<summary><b>Les publicités apparaissent toujours après mise à jour ?</b></summary>
<br>
1. Videz le cache de votre navigateur ou forcez le rechargement de la page (<code>Ctrl + F5</code>).<br>
2. Assurez-vous qu'aucun autre script ou extension de blocage Twitch obsolète n'entre en conflit.<br>
3. Vérifiez dans Violentmonkey ou Tampermonkey que le script est activé et à la version la plus récente.
4. Twitch peut aussi diffuser des publicités sur tous les flux de secours. Dans ce cas, l'image peut rester noire pendant la coupure, même si les segments publicitaires sont retirés.
</details>

---

## ⚖️ Licence

Ce projet est distribué sous licence open-source. À utiliser à des fins personnelles et éducatives.
