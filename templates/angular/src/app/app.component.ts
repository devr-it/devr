import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css'
})
export class AppComponent {
  title = 'template-angular';

  /** Shown on the starter screen. */
  links = [
    { label: 'Angular docs', href: 'https://angular.dev' },
    { label: 'Tutorials', href: 'https://angular.dev/tutorials' },
    { label: 'Angular CLI', href: 'https://angular.dev/tools/cli' },
  ];
}
